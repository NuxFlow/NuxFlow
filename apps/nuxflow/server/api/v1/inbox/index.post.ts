import { defineEventHandler, getHeader, readBody, readMultipartFormData } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import type { H3Event } from 'h3'
import { z } from 'zod'
import { ulid } from 'ulid'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { emailMessages, mailboxes } from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'
import { scopedById } from '../../../utils/db-helpers'
import { requireRole } from '../../../utils/permissions'
import {
  countUnreadInbox,
  deleteEmailObjectsBatch,
  mailboxAddresses,
  storeOutboundAttachments,
  textToEmailHtml,
  validateOutboundAttachments,
  type MultipartFilePart,
} from '../../../utils/inbox'
import { loadEmailConfig, sendEmailWithConfig, type EmailOutboundAttachment } from '../../../utils/email'
import {
  CATCH_ALL_LOCAL_PART,
  INBOUND_HANDLE_SETTING,
  MAX_REPLY_RECIPIENTS,
  MAX_TYPED_CC,
  makeSnippet,
} from '../../../utils/inbound-email'
import { resolveStringSetting } from '../../../utils/settings'
import { writeAuditLog } from '../../../utils/audit'
import { rateLimit } from '../../../utils/rate-limit'
import { assertContentLength } from '../../../utils/validate'
import { errorMessage } from '../../../utils/errors'
import { created, httpError } from '../../../utils/response'
import { requireSiteId } from '../../../utils/site-context'
import { getSiteInfo } from '../../../utils/site-info'

const bulkSchema = z.object({
  kind: z.literal('bulk').optional(),
  ids: z.array(z.string().min(1)).min(1).max(100),
  action: z.enum(['read', 'new', 'archived', 'spam', 'delete']),
})

const composeSchema = z.object({
  kind: z.literal('compose').optional(),
  to: z.email().max(254),
  cc: z.array(z.email().max(254)).max(MAX_TYPED_CC).default([]),
  subject: z.string().trim().min(1, 'Subject is required').max(300),
  body: z.string().trim().min(1, 'Message is required').max(50_000),
  mailboxId: z.string().min(1).optional(),
})

async function handleBulk(event: H3Event, body: z.infer<typeof bulkSchema>) {
  const { userId } = await requireRole(event, body.action === 'delete' ? 'admin' : 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)

  const uniqueIds = [...new Set(body.ids)]
  const scopeWhere = and(
    eq(emailMessages.siteId, siteId),
    inArray(emailMessages.id, uniqueIds),
    isNull(emailMessages.contentItemId),
  )

  const existing = await db.query.emailMessages.findMany({
    where: scopeWhere,
    columns: { id: true, status: true, category: true, rawKey: true, attachments: true },
  })
  if (!existing.length) {
    return { updated: 0, unread: await countUnreadInbox(db, siteId) }
  }
  const matchedIds = existing.map(m => m.id)
  const matchedWhere = and(eq(emailMessages.siteId, siteId), inArray(emailMessages.id, matchedIds))

  if (body.action === 'delete') {
    await db.delete(emailMessages).where(matchedWhere)
    await deleteEmailObjectsBatch(event, existing)
    await writeAuditLog(event, userId, {
      action: 'delete',
      resource: 'email_message',
      resourceId: matchedIds[0]!,
      before: { bulk: true, count: matchedIds.length, ids: matchedIds },
    })
  }
  else if (body.action === 'spam') {
    await db.update(emailMessages)
      .set({ status: 'spam', category: 'spam' })
      .where(matchedWhere)
    await writeAuditLog(event, userId, {
      action: 'update',
      resource: 'email_message',
      resourceId: matchedIds[0]!,
      after: { bulk: true, action: 'spam', count: matchedIds.length },
    })
  }
  else {
    // Moving messages out of spam also clears the 'spam' category label, matching [id].patch.ts.
    const unspamIds = existing.filter(m => m.status === 'spam' && m.category === 'spam').map(m => m.id)
    if (unspamIds.length) {
      await db.update(emailMessages)
        .set({ category: 'other' })
        .where(and(eq(emailMessages.siteId, siteId), inArray(emailMessages.id, unspamIds)))
    }
    await db.update(emailMessages)
      .set({ status: body.action })
      .where(matchedWhere)
    await writeAuditLog(event, userId, {
      action: 'update',
      resource: 'email_message',
      resourceId: matchedIds[0]!,
      after: { bulk: true, action: body.action, count: matchedIds.length },
    })
  }

  return { updated: matchedIds.length, unread: await countUnreadInbox(db, siteId) }
}

async function handleCompose(event: H3Event, payload: z.infer<typeof composeSchema>, attachments: EmailOutboundAttachment[]) {
  const { userId } = await requireRole(event, 'editor')
  await rateLimit(event, { keyPrefix: `inbox-compose:${userId}`, limit: 60, windowMs: 3_600_000 })
  const db = useDb(event)
  const siteId = requireSiteId(event)

  const [mailbox, site, config, handle] = await Promise.all([
    payload.mailboxId
      ? db.query.mailboxes.findFirst({ where: scopedById(mailboxes.id, payload.mailboxId, mailboxes.siteId, siteId) })
      : Promise.resolve(undefined),
    getSiteInfo(event, siteId),
    loadEmailConfig(event),
    resolveStringSetting(event, INBOUND_HANDLE_SETTING),
  ])

  if (payload.mailboxId && (!mailbox || mailbox.kind !== 'inbox' || !mailbox.enabled)) {
    badRequest('Selected mailbox is not available')
  }

  const siteDomain = (site?.domain ?? config.domain ?? '').replace(/^www\./, '').split(':')[0]!.toLowerCase()
  let from: string | undefined
  let replyTo: string | undefined
  if (mailbox && mailbox.localPart !== CATCH_ALL_LOCAL_PART) {
    const addrs = mailboxAddresses(mailbox.localPart, siteDomain, handle || null)
    if (siteDomain) from = addrs.siteAddress
    if (addrs.platformAddress && !from) replyTo = addrs.platformAddress
  }

  const toAddress = payload.to.trim().toLowerCase()
  const ownDomains = new Set([siteDomain, String(useRuntimeConfig().inboundEmailDomain ?? '').toLowerCase()].filter(Boolean))
  const cc = [...new Set(payload.cc.map(a => a.trim().toLowerCase()))]
    .filter(a => a !== toAddress && !ownDomains.has(a.split('@').pop() ?? ''))
  if (1 + cc.length > MAX_REPLY_RECIPIENTS) {
    validationError(`An email can go to at most ${MAX_REPLY_RECIPIENTS} people. Copy fewer in.`)
  }

  const html = textToEmailHtml(payload.body)
  let messageId: string | undefined
  try {
    ;({ messageId } = await sendEmailWithConfig(config, {
      to: toAddress,
      ...(cc.length ? { cc } : {}),
      subject: payload.subject,
      html,
      text: payload.body,
      from,
      replyTo,
      ...(attachments.length ? { attachments } : {}),
      category: 'inbox_compose',
    }, event))
  }
  catch (err) {
    throw httpError({ status: 502, message: `The email could not be sent: ${errorMessage(err, String(err))}` })
  }

  const id = ulid()
  const { meta, storedBytes } = await storeOutboundAttachments(event, siteId, id, attachments)

  await db.insert(emailMessages).values({
    id,
    siteId,
    mailboxId: mailbox?.id ?? null,
    threadId: id,
    direction: 'outbound',
    messageId: messageId ? (messageId.startsWith('<') ? messageId : `<${messageId}>`) : null,
    fromAddress: from ?? config.fromAddress ?? `noreply@${config.domain}`,
    fromName: config.fromName ?? null,
    toAddress,
    ccAddresses: cc.length ? cc : null,
    subject: payload.subject,
    snippet: makeSnippet(payload.body),
    textBody: payload.body,
    htmlBody: html,
    attachments: meta.length ? meta : null,
    storedBytes,
    status: 'read',
    sentByUserId: userId,
  })

  await writeAuditLog(event, userId, {
    action: 'create',
    resource: 'email_message',
    resourceId: id,
    after: { to: toAddress, ...(cc.length ? { cc } : {}), subject: payload.subject, attachments: meta.length },
  })

  return created(event, { id, threadId: id })
}

/**
 * Handles both bulk inbox actions (`kind: 'bulk'` or `{ ids, action }`) and composing a new
 * email (`kind: 'compose'` or `{ to, subject, body }` / multipart form data). Shares the
 * `/api/v1/inbox` address so adding these operations does not add a new typed route to
 * Nitro's InternalApi (which is near TypeScript's TS2589 limit).
 */
export default defineEventHandler(async (event) => {
  // Authenticate before reading up to 15 MB of multipart/JSON body.
  await requireRole(event, 'editor')
  const ct = getHeader(event, 'content-type') ?? ''
  if (ct.toLowerCase().startsWith('multipart/form-data')) {
    assertContentLength(event, 15 * 1024 * 1024, 'Attachments cannot exceed 15 MB in total.')
    const parts = await readMultipartFormData(event)
    if (!parts) badRequest('Missing form data')
    const fields: Record<string, string> = {}
    const files: MultipartFilePart[] = []
    for (const part of parts) {
      if (part.filename) {
        files.push({ filename: part.filename, type: part.type, data: part.data })
      }
      else if (part.name) {
        fields[part.name] = new TextDecoder().decode(part.data)
      }
    }
    let cc: string[] = []
    if (fields.cc) {
      try {
        const parsed: unknown = JSON.parse(fields.cc)
        if (Array.isArray(parsed)) cc = parsed.filter((v): v is string => typeof v === 'string')
      }
      catch {
        cc = fields.cc.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean)
      }
    }
    const result = composeSchema.safeParse({
      to: fields.to,
      cc,
      subject: fields.subject,
      body: fields.body,
      mailboxId: fields.mailboxId || undefined,
    })
    if (!result.success) {
      validationError(result.error.issues[0]?.message ?? 'Invalid input')
    }
    return handleCompose(event, result.data, validateOutboundAttachments(files))
  }

  const raw = await readBody<Record<string, unknown>>(event)
  if (raw && typeof raw === 'object' && (raw.kind === 'bulk' || ('ids' in raw && 'action' in raw))) {
    const parsed = bulkSchema.safeParse(raw)
    if (!parsed.success) validationError(parsed.error.issues[0]?.message ?? 'Invalid bulk action')
    return handleBulk(event, parsed.data)
  }

  const parsed = composeSchema.safeParse(raw)
  if (!parsed.success) validationError(parsed.error.issues[0]?.message ?? 'Invalid email payload')
  return handleCompose(event, parsed.data, [])
})

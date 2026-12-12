import { defineEventHandler, getHeader, getRouterParam, readMultipartFormData } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import { z } from 'zod'
import { ulid } from 'ulid'
import { emailMessages, mailboxes } from '@nuxflow/db/schema'
import { useDb } from '../../../../utils/db'
import { scopedById } from '../../../../utils/db-helpers'
import { requireRole } from '../../../../utils/permissions'
import { assertContentLength, parseBody } from '../../../../utils/validate'
import { getEmailMessageOrThrow, storeOutboundAttachments, textToEmailHtml, validateOutboundAttachments, type MultipartFilePart } from '../../../../utils/inbox'
import { loadEmailConfig, sendEmailWithConfig, escapeHtml, type EmailOutboundAttachment } from '../../../../utils/email'
import { parseRecipient, makeSnippet, CATCH_ALL_LOCAL_PART, MAX_REPLY_RECIPIENTS, MAX_TYPED_CC } from '../../../../utils/inbound-email'
import { writeAuditLog } from '../../../../utils/audit'
import { rateLimit } from '../../../../utils/rate-limit'
import { errorMessage } from '../../../../utils/errors'
import { created, httpError } from '../../../../utils/response'
import { requireSiteId } from '../../../../utils/site-context'
import { requirePlanFeature } from '../../../../utils/hosting-plans'
import { getSiteInfo } from '../../../../utils/site-info'

const bodySchema = z.object({
  body: z.string().trim().min(1).max(50_000),
  /** Include the original message, quoted, under the reply. */
  quote: z.boolean().default(true),
  /** Copy in everyone else the message was addressed to (stored when it arrived). */
  replyAll: z.boolean().default(false),
  /** A few more people to copy in, typed by the person replying. */
  cc: z.array(z.email().max(254)).max(MAX_TYPED_CC).default([]),
})

function replySubject(subject: string): string {
  return /^re:/i.test(subject.trim()) ? subject : `Re: ${subject || '(no subject)'}`
}

async function parseReplyPayload(event: Parameters<typeof parseBody>[0]): Promise<{
  body: z.infer<typeof bodySchema>
  attachments: EmailOutboundAttachment[]
}> {
  const ct = getHeader(event, 'content-type') ?? ''
  if (!ct.toLowerCase().startsWith('multipart/form-data')) {
    return { body: await parseBody(event, bodySchema), attachments: [] }
  }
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
  const result = bodySchema.safeParse({
    body: fields.body,
    quote: fields.quote === undefined ? true : fields.quote !== 'false' && fields.quote !== '0',
    replyAll: fields.replyAll === 'true' || fields.replyAll === '1',
    cc,
  })
  if (!result.success) {
    validationError(result.error.issues[0]?.message ?? 'Invalid input')
  }
  return { body: result.data, attachments: validateOutboundAttachments(files) }
}

/**
 * Replies to an inbox message by email. Which address it's sent from depends on where
 * the original arrived:
 *  - on the site's own domain → from that same address (`contact@acme.com`), so the
 *    conversation stays on one address. Needs that domain onboarded for *sending* too
 *    (Email Routing and Email Sending are enabled separately).
 *  - on the platform domain → from the site's normal From address, with Reply-To set to
 *    the platform alias so the customer's answer comes back into this inbox.
 * The reply is stored in the same thread as an outbound message.
 */
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  await requirePlanFeature(event, 'inbox')
  await rateLimit(event, { keyPrefix: `inbox-reply:${userId}`, limit: 60, windowMs: 3_600_000 })
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const { body, attachments } = await parseReplyPayload(event)

  const original = await getEmailMessageOrThrow(db, siteId, id)
  if (original.direction !== 'inbound' || original.contentItemId) badRequest('Only received messages can be replied to')

  const [mailbox, site] = await Promise.all([
    original.mailboxId ? db.query.mailboxes.findFirst({ where: scopedById(mailboxes.id, original.mailboxId, mailboxes.siteId, siteId) }) : Promise.resolve(undefined),
    getSiteInfo(event, siteId),
  ])
  const config = await loadEmailConfig(event)

  const siteDomain = (site?.domain ?? '').replace(/^www\./, '').split(':')[0]!.toLowerCase()
  const arrivedAt = parseRecipient(original.toAddress)
  let from: string | undefined
  let replyTo: string | undefined
  if (arrivedAt && arrivedAt.domain === siteDomain) {
    // Reply from the address the customer wrote to (sub-address tag dropped). For a
    // catch-all mailbox that's whatever local part they used.
    const local = mailbox && mailbox.localPart !== CATCH_ALL_LOCAL_PART ? mailbox.localPart : arrivedAt.local
    from = `${local}@${siteDomain}`
  }
  else {
    replyTo = original.toAddress
  }

  const headers: Record<string, string> = {}
  if (original.messageId) {
    headers['In-Reply-To'] = original.messageId
    headers.References = [original.references, original.messageId].filter(Boolean).join(' ').slice(-1900)
  }

  let text = body.body
  let html = textToEmailHtml(body.body)
  if (body.quote) {
    const who = original.fromName ? `${original.fromName} <${original.fromAddress}>` : original.fromAddress
    const quoted = (original.textBody ?? '').split(/\r?\n/).slice(0, 80)
    const when = quoteDate(original.createdAt, site?.timezone, site?.locale)
    text += `\n\nOn ${when}, ${who} wrote:\n${quoted.map(l => `> ${l}`).join('\n')}`
    html += `<p style="color:#6b7280">On ${escapeHtml(when)}, ${escapeHtml(who)} wrote:</p><blockquote style="margin:0 0 0 8px;padding-left:12px;border-left:3px solid #d1d5db;color:#6b7280">${textToEmailHtml(quoted.join('\n'))}</blockquote>`
  }

  // The sender's Reply-To when they set one (mailing lists, contact forms), else From.
  const replyAddress = original.replyToAddress || original.fromAddress

  // Who's copied in: the thread's other people (Reply all) and any typed in, never this
  // site's own addresses (that would loop mail back here) and never more than a handful.
  const ownDomains = new Set([siteDomain, String(useRuntimeConfig().inboundEmailDomain ?? '').toLowerCase()].filter(Boolean))
  const cc = [...new Set([...(body.replyAll ? original.ccAddresses ?? [] : []), ...body.cc].map(a => a.trim().toLowerCase()))]
    .filter(a => a !== replyAddress.toLowerCase() && !ownDomains.has(a.split('@').pop() ?? ''))
  if (1 + cc.length > MAX_REPLY_RECIPIENTS) {
    validationError(`A reply can go to at most ${MAX_REPLY_RECIPIENTS} people. Copy fewer in.`)
  }
  const subject = replySubject(original.subject)
  let messageId: string | undefined
  try {
    ;({ messageId } = await sendEmailWithConfig(config, {
      to: replyAddress,
      ...(cc.length ? { cc } : {}),
      subject,
      html,
      text,
      from,
      replyTo,
      headers,
      ...(attachments.length ? { attachments } : {}),
      category: 'inbox_reply',
    }, event))
  }
  catch (err) {
    throw httpError({ status: 502, message: `The reply could not be sent: ${errorMessage(err, String(err))}` })
  }

  const replyId = ulid()
  const { meta, storedBytes } = await storeOutboundAttachments(event, siteId, replyId, attachments)
  await db.insert(emailMessages).values({
    id: replyId,
    siteId,
    mailboxId: original.mailboxId,
    threadId: original.threadId,
    direction: 'outbound',
    // Stored in angle-bracket form so a customer's In-Reply-To matches it on the way back.
    messageId: messageId ? (messageId.startsWith('<') ? messageId : `<${messageId}>`) : null,
    inReplyTo: original.messageId,
    fromAddress: from ?? config.fromAddress ?? `noreply@${config.domain}`,
    fromName: config.fromName ?? null,
    toAddress: replyAddress,
    ccAddresses: cc.length ? cc : null,
    subject,
    snippet: makeSnippet(body.body),
    textBody: text,
    htmlBody: html,
    attachments: meta.length ? meta : null,
    storedBytes,
    status: 'read',
    sentByUserId: userId,
  })
  if (original.status === 'new') {
    await db.update(emailMessages).set({ status: 'read' }).where(scopedById(emailMessages.id, id, emailMessages.siteId, siteId))
  }

  await writeAuditLog(event, userId, {
    action: 'create',
    resource: 'email_message',
    resourceId: replyId,
    after: { to: replyAddress, ...(cc.length ? { cc } : {}), subject, inReplyTo: id },
  })

  return created(event, { id: replyId })
})

/**
 * "10 Dec 2026, 07:44" in the site's own time zone for the quote line (QA GAP-014: it gave
 * the raw UTC timestamp). Stored dates are SQLite's "YYYY-MM-DD HH:MM:SS" in UTC.
 */
function quoteDate(stored: string, timeZone?: string | null, locale?: string | null): string {
  const d = new Date(/z|[+-]\d\d:?\d\d$/i.test(stored) ? stored : `${stored.replace(' ', 'T')}Z`)
  if (Number.isNaN(d.getTime())) return `${stored} UTC`
  try {
    return d.toLocaleString(locale || 'en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: timeZone || 'UTC' })
  } catch {
    return d.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })
  }
}

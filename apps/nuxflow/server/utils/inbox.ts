import { useRuntimeConfig } from 'nitropack/runtime'
import type { H3Event } from 'h3'
import { and, asc, eq, isNull, ne, or, sql } from 'drizzle-orm'
import { emailMessages, mailboxes, siteSettings, sites, userSiteRoles, users, type EmailAttachmentMeta } from '@nuxflow/db/schema'
import type { Db } from './db'
import { useDb } from './db'
import { getCfBindings } from './cf-env'
import { checkPlanLimit, planLimitMessage } from './hosting-plans'
import { resolveStringSetting, saveSetting } from './settings'
import { CATCH_ALL_LOCAL_PART, INBOUND_HANDLE_SETTING } from './inbound-email'
import { getPoolId } from './control-plane'
import { forbidden, httpError } from './response'
import { escapeHtml, type EmailOutboundAttachment } from './email'
import { MAX_OUTBOUND_ATTACHMENTS, MAX_OUTBOUND_ATTACHMENT_BYTES, type InboxTeamMember } from '../../shared/lib/inbox-types'

export type EmailMessageRow = typeof emailMessages.$inferSelect

export async function getEmailMessageOrThrow(db: Db, siteId: string, id: string): Promise<EmailMessageRow> {
  const row = await db.query.emailMessages.findFirst({
    where: and(eq(emailMessages.id, id), eq(emailMessages.siteId, siteId)),
  })
  if (!row) notFound('Message not found')
  return row
}

/** Removes a message's raw .eml and attachments from R2. Best-effort — never throws. */
export async function deleteEmailObjects(event: H3Event, message: Pick<EmailMessageRow, 'rawKey' | 'attachments'>): Promise<void> {
  const { r2 } = getCfBindings(event)
  if (!r2) return
  const keys = [message.rawKey, ...(message.attachments ?? []).map(a => a.key)].filter((k): k is string => !!k)
  if (!keys.length) return
  try {
    await r2.delete(keys)
  }
  catch (err) {
    console.error('[inbox] Failed to delete R2 objects:', err)
  }
}

export const LOCAL_PART_RE = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9])?$/

/** Local parts NuxFlow uses itself or that invite abuse; `*` is the catch-all and is allowed. */
export const RESERVED_LOCAL_PARTS = new Set(['postmaster', 'abuse', 'noreply', 'no-reply', 'mailer-daemon'])

export function isValidMailboxLocalPart(local: string): boolean {
  if (local === CATCH_ALL_LOCAL_PART) return true
  // `post-…` is the post-by-email namespace; `+` would collide with sub-addressing.
  return LOCAL_PART_RE.test(local) && !local.startsWith('post-') && !RESERVED_LOCAL_PARTS.has(local)
}

/**
 * The site's handle on the shared platform domain (`<handle>+contact@in.platform.com`),
 * created on first use from the site's domain — `acme.com` → `acme`, with a numeric
 * suffix if another site already has it. Null when no platform domain is configured.
 *
 * In a member pool the handle ends in `.<pool id>` (`acme.clientx`): the shared domain's
 * mail all reaches the control plane, which can tell from that which pool to hand it to,
 * and handles stay unique across pools, each of which only checks its own.
 */
export async function ensureInboundHandle(event: H3Event, db: Db, siteId: string): Promise<string | null> {
  const platform = String(useRuntimeConfig().inboundEmailDomain ?? '').trim()
  if (!platform) return null
  const poolId = getPoolId()
  const suffix = poolId ? `.${poolId}` : ''
  const existing = await resolveStringSetting(event, INBOUND_HANDLE_SETTING)
  if (typeof existing === 'string' && existing && (poolId ? existing.endsWith(suffix) : !existing.includes('.'))) return existing

  const site = await db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { domain: true } })
  // Shorter in a pool, so `<handle>.<pool id>+<mailbox>` stays a sensible length.
  const base = (site?.domain ?? 'site').replace(/^www\./, '').split('.')[0]!.toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, poolId ? 20 : 30) || 'site'
  // The unique index on handle values (idx_site_settings_inbound_handle) is the real guard: two sites
  // claiming the same free handle at once both pass the lookup, and the loser's insert
  // fails — it just moves on to the next suffix.
  for (let n = 1; n < 1000; n++) {
    const handle = `${base}${n === 1 ? '' : n}${suffix}`
    const taken = await db.query.siteSettings.findFirst({
      where: and(eq(siteSettings.key, INBOUND_HANDLE_SETTING), eq(siteSettings.value, handle)),
      columns: { id: true },
    })
    if (taken) continue
    try {
      await saveSetting(event, INBOUND_HANDLE_SETTING, handle)
      return handle
    } catch (err) {
      if (!/unique/i.test(String(err) + String((err as { cause?: unknown })?.cause ?? ''))) throw err
    }
  }
  throw httpError({ status: 500, message: 'Could not allocate an inbound email handle' })
}

/** Addresses a mailbox answers on — the site's own domain and, if configured, the platform domain. */
export function mailboxAddresses(localPart: string, siteDomain: string, handle: string | null): { siteAddress: string; platformAddress: string | null } {
  const domain = siteDomain.replace(/^www\./, '').split(':')[0]!
  const platform = String(useRuntimeConfig().inboundEmailDomain ?? '').trim()
  const isCatchAll = localPart === CATCH_ALL_LOCAL_PART
  return {
    siteAddress: isCatchAll ? `*@${domain}` : `${localPart}@${domain}`,
    platformAddress: handle && platform
      ? (isCatchAll ? `${handle}@${platform}` : `${handle}+${localPart}@${platform}`)
      : null,
  }
}

/**
 * Messages that belong in the Inbox: those at an inbox address, and those whose address was
 * deleted since (mailbox_id nulled by the delete route) — deleting an address keeps its mail.
 * Post-by-email records (a `post` mailbox, or the dangling id of a rotated one) stay out.
 * Use with a LEFT JOIN on mailboxes.
 */
export function inInboxCondition() {
  return or(isNull(emailMessages.mailboxId), eq(mailboxes.kind, 'inbox'))!
}

export async function countUnreadInbox(db: Db, siteId: string): Promise<number> {
  const [row] = await db.select({ n: sql<number>`count(*)` }).from(emailMessages)
    .leftJoin(mailboxes, eq(mailboxes.id, emailMessages.mailboxId))
    .where(and(eq(emailMessages.siteId, siteId), eq(emailMessages.status, 'new'), eq(emailMessages.direction, 'inbound'), inInboxCondition()))
  return row?.n ?? 0
}

/** Removes raw .eml and attachments for many messages from R2. Best-effort — never throws. */
export async function deleteEmailObjectsBatch(event: H3Event, messages: Pick<EmailMessageRow, 'rawKey' | 'attachments'>[]): Promise<void> {
  const { r2 } = getCfBindings(event)
  if (!r2) return
  const keys: string[] = []
  for (const m of messages) {
    if (m.rawKey) keys.push(m.rawKey)
    for (const a of m.attachments ?? []) {
      if (a.key) keys.push(a.key)
    }
  }
  if (!keys.length) return
  try {
    // R2 delete accepts up to 1000 keys per call.
    for (let i = 0; i < keys.length; i += 1000) {
      await r2.delete(keys.slice(i, i + 1000))
    }
  }
  catch (err) {
    console.error('[inbox] Failed to delete R2 objects:', err)
  }
}

/** Converts plain-text email paragraphs into simple safe HTML paragraphs. */
export function textToEmailHtml(text: string): string {
  return text.split(/\n\s*\n/)
    .map(p => p.trim())
    .filter(Boolean)
    .map(p => `<p>${escapeHtml(p).replace(/\r?\n/g, '<br>')}</p>`)
    .join('')
}

function sanitizeAttachmentFilename(name: string | undefined): string {
  const cleaned = Array.from((name ?? 'attachment').replace(/[/\\]/g, '_'))
    .filter((ch) => {
      const code = ch.charCodeAt(0)
      return code >= 0x20 && code !== 0x7F
    })
    .join('')
    .trim()
    .slice(0, 120)
  return cleaned || 'attachment'
}

export interface MultipartFilePart {
  filename?: string
  type?: string
  data: Uint8Array
}

/** Validates uploaded outbound attachment parts and converts them into outbound email attachments. */
export function validateOutboundAttachments(parts: MultipartFilePart[]): EmailOutboundAttachment[] {
  if (parts.length > MAX_OUTBOUND_ATTACHMENTS) {
    validationError(`You can attach at most ${MAX_OUTBOUND_ATTACHMENTS} files per email.`)
  }
  let totalBytes = 0
  const out: EmailOutboundAttachment[] = []
  for (const part of parts) {
    const bytes = part.data instanceof Uint8Array ? part.data : new Uint8Array(part.data)
    if (bytes.byteLength === 0) continue
    totalBytes += bytes.byteLength
    if (totalBytes > MAX_OUTBOUND_ATTACHMENT_BYTES) {
      validationError('Attachments cannot exceed 10 MB in total.')
    }
    out.push({
      filename: sanitizeAttachmentFilename(part.filename),
      contentType: (part.type || 'application/octet-stream').trim().slice(0, 120),
      content: bytes,
    })
  }
  return out
}

/** Stores outbound email attachments in R2 (when bound) so sent threads keep downloadable copies. */
export async function storeOutboundAttachments(
  event: H3Event,
  siteId: string,
  messageId: string,
  attachments: EmailOutboundAttachment[],
): Promise<{ meta: EmailAttachmentMeta[]; storedBytes: number }> {
  if (!attachments.length) return { meta: [], storedBytes: 0 }
  const { r2 } = getCfBindings(event)
  const totalBytes = attachments.reduce((sum, a) => sum + a.content.byteLength, 0)
  if (r2 && totalBytes > 0) {
    const room = await checkPlanLimit(useDb(event), siteId, 'storage', totalBytes)
    if (!room.allowed) {
      throw forbidden(planLimitMessage('storage', room.max ?? 0), { code: 'plan_limit', limit: 'storage', used: room.used, max: room.max })
    }
  }
  const meta: EmailAttachmentMeta[] = []
  let storedBytes = 0
  for (let i = 0; i < attachments.length; i++) {
    const a = attachments[i]!
    let key: string | null = null
    if (r2) {
      key = `_private/${siteId}/email/${messageId}/${i}-${a.filename}`
      try {
        await r2.put(key, a.content, { httpMetadata: { contentType: a.contentType } })
        storedBytes += a.content.byteLength
      }
      catch (err) {
        console.error('[inbox] Failed to store outbound attachment in R2:', err)
        key = null
      }
    }
    meta.push({
      filename: a.filename,
      contentType: a.contentType,
      size: a.content.byteLength,
      key,
    })
  }
  return { meta, storedBytes }
}

/** Site team members (excluding visitor 'member' role) who can be assigned inbox messages. */
export async function listInboxTeamMembers(db: Db, siteId: string): Promise<InboxTeamMember[]> {
  return db.select({
    id: users.id,
    name: users.name,
    email: users.email,
  })
    .from(userSiteRoles)
    .innerJoin(users, eq(users.id, userSiteRoles.userId))
    .where(and(eq(userSiteRoles.siteId, siteId), ne(userSiteRoles.role, 'member')))
    .orderBy(asc(users.name))
}

/** Ensures a target assignee holds a team role on this site. */
export async function assertValidAssignee(db: Db, siteId: string, userId: string): Promise<void> {
  const row = await db.query.userSiteRoles.findFirst({
    where: and(eq(userSiteRoles.siteId, siteId), eq(userSiteRoles.userId, userId), ne(userSiteRoles.role, 'member')),
    columns: { userId: true },
  })
  if (!row) validationError('Assignee must be a team member on this site.')
}

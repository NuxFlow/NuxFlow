import type { H3Event } from 'h3'
import { and, eq, isNull, or, sql } from 'drizzle-orm'
import { emailMessages, mailboxes, siteSettings, sites } from '@nuxflow/db/schema'
import type { Db } from './db'
import { getCfBindings } from './cf-env'
import { resolveStringSetting, saveSetting } from './settings'
import { CATCH_ALL_LOCAL_PART, INBOUND_HANDLE_SETTING } from './inbound-email'
import { getPoolId } from './control-plane'
import { httpError } from './response'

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
  if (typeof existing === 'string' && existing && existing.endsWith(suffix)) return existing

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

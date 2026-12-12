import { getHeader } from 'h3'
import { useRuntimeConfig } from 'nitropack/runtime'
import type { H3Event } from 'h3'
import { ulid } from 'ulid'
import { and, desc, eq, gte, sql } from 'drizzle-orm'
import { emailLog, siteDomains, sites } from '@nuxflow/db/schema'
import { resolveStringSetting } from './settings'
import { getEmailBinding } from './cf-env'
import { useDb } from './db'
import { getSiteInfo, isPrimarySite } from './site-info'
import { countUsage } from './usage'
import { checkPlanLimit, PlanLimitError } from './hosting-plans'
import { isHostingPlatform } from './hosting-platform'
import { bytesToBase64 } from './buffer'

export { escapeHtml } from '../../shared/lib/html-text'

export type EmailProvider = 'console' | 'cloudflare' | 'resend' | 'brevo' | 'zepto'

export interface EmailOutboundAttachment {
  filename: string
  contentType: string
  content: Uint8Array
}

export interface EmailMessage {
  to: string | string[]
  subject: string
  html: string
  text?: string
  /** Overrides the configured From address (e.g. an inbox reply sent from `contact@`). */
  from?: string
  /** Overrides the configured display name. */
  fromName?: string
  replyTo?: string
  /**
   * Copied-in addresses (an Inbox reply-all). Every one counts as a recipient for the
   * plan's email allowance and the log. Cloudflare allows 50 recipients per email in all.
   */
  cc?: string[]
  /**
   * Extra headers — threading (`In-Reply-To`, `References`) and `List-Unsubscribe`.
   * Cloudflare's binding only accepts its whitelisted headers
   * (https://developers.cloudflare.com/email-service/reference/headers/) and throws
   * E_HEADER_NOT_ALLOWED on anything else, so stick to standard ones.
   */
  headers?: Record<string, string>
  /** Outbound file attachments (inbox replies & composed emails). */
  attachments?: EmailOutboundAttachment[]
  /** Grouping label for email_log ('auth', 'invite', 'notification', 'inbox_reply', …). */
  category?: string
}

export interface EmailConfig {
  emailProvider: string
  fromAddress?: string
  fromName?: string
  resendApiKey?: string
  brevoApiKey?: string
  zeptoApiKey?: string
  domain: string
  /** Attributes the send in email_log; omitted only by callers with no site (tests). */
  siteId?: string
  /** The site's display name, for templates — distinct from fromName, which may be e.g. "Acme Support". */
  siteName?: string
}

export interface SendResult {
  /** Provider-assigned id — Cloudflare's is the RFC Message-ID used for reply threading. */
  messageId?: string
}

interface ResolvedSender { address: string; name?: string }

function resolveSender(msg: EmailMessage, config: EmailConfig): ResolvedSender {
  const address = msg.from ?? (config.fromAddress || `noreply@${config.domain}`)
  const name = (msg.fromName ?? config.fromName)?.trim() || undefined
  return { address, name }
}

/** RFC 5322 `"Name" <addr>` — quotes and backslashes in the name escaped. */
function formatAddress({ address, name }: ResolvedSender): string {
  if (!name) return address
  return `"${name.replace(/["\\]/g, '\\$&')}" <${address}>`
}

function toList(to: string | string[]): string[] {
  return Array.isArray(to) ? to : [to]
}

/** Everyone a message goes to: To plus CC. */
function allRecipients(msg: EmailMessage): string[] {
  return [...toList(msg.to), ...(msg.cc ?? [])]
}

async function readJson(res: Response): Promise<Record<string, unknown> | null> {
  try {
    return await res.json() as Record<string, unknown>
  }
  catch {
    return null
  }
}

async function sendViaResend(msg: EmailMessage, config: EmailConfig): Promise<SendResult> {
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${config.resendApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: formatAddress(resolveSender(msg, config)),
      to: toList(msg.to),
      ...(msg.cc?.length ? { cc: msg.cc } : {}),
      subject: msg.subject,
      html: msg.html,
      text: msg.text,
      ...(msg.replyTo ? { reply_to: msg.replyTo } : {}),
      ...(msg.headers ? { headers: msg.headers } : {}),
      ...(msg.attachments?.length ? {
        attachments: msg.attachments.map(a => ({
          filename: a.filename,
          content: bytesToBase64(a.content),
          content_type: a.contentType,
        })),
      } : {}),
    }),
  })
  if (!res.ok) throw new Error(`Resend error ${res.status}: ${await res.text()}`)
  const body = await readJson(res)
  return { messageId: typeof body?.id === 'string' ? body.id : undefined }
}

async function sendViaBrevo(msg: EmailMessage, config: EmailConfig): Promise<SendResult> {
  const sender = resolveSender(msg, config)
  const res = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': config.brevoApiKey!,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      sender: { email: sender.address, ...(sender.name ? { name: sender.name } : {}) },
      to: toList(msg.to).map(e => ({ email: e })),
      ...(msg.cc?.length ? { cc: msg.cc.map(e => ({ email: e })) } : {}),
      ...(msg.replyTo ? { replyTo: { email: msg.replyTo } } : {}),
      ...(msg.headers ? { headers: msg.headers } : {}),
      ...(msg.attachments?.length ? {
        attachment: msg.attachments.map(a => ({
          name: a.filename,
          content: bytesToBase64(a.content),
        })),
      } : {}),
      subject: msg.subject,
      htmlContent: msg.html,
      textContent: msg.text,
    }),
  })
  if (!res.ok) throw new Error(`Brevo error ${res.status}: ${await res.text()}`)
  const body = await readJson(res)
  return { messageId: typeof body?.messageId === 'string' ? body.messageId : undefined }
}

async function sendViaZepto(msg: EmailMessage, config: EmailConfig): Promise<SendResult> {
  const sender = resolveSender(msg, config)
  const res = await fetch('https://api.zeptomail.com/v1.1/email', {
    method: 'POST',
    headers: {
      Authorization: `Zoho-enczapikey ${config.zeptoApiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      from: { address: sender.address, ...(sender.name ? { name: sender.name } : {}) },
      to: toList(msg.to).map(e => ({ email_address: { address: e } })),
      ...(msg.cc?.length ? { cc: msg.cc.map(e => ({ email_address: { address: e } })) } : {}),
      ...(msg.replyTo ? { reply_to: [{ address: msg.replyTo }] } : {}),
      ...(msg.headers ? { mime_headers: msg.headers } : {}),
      ...(msg.attachments?.length ? {
        attachments: msg.attachments.map(a => ({
          name: a.filename,
          content: bytesToBase64(a.content),
          mime_type: a.contentType,
        })),
      } : {}),
      subject: msg.subject,
      htmlbody: msg.html,
      textbody: msg.text,
    }),
  })
  if (!res.ok) throw new Error(`ZeptoMail error ${res.status}: ${await res.text()}`)
  const body = await readJson(res)
  return { messageId: typeof body?.request_id === 'string' ? body.request_id : undefined }
}

/**
 * Cloudflare's native transactional email binding (`send_email` in wrangler.toml) — no
 * third-party account or API key needed, just `wrangler email sending enable <domain>`
 * for whichever domain `from` uses. This is the recommended provider for NuxFlow sites,
 * since every deployment already has a Cloudflare account by definition.
 *
 * Transactional only — Cloudflare's Email Service terms exclude marketing/bulk mail, so a
 * future newsletter feature must send through a third-party provider, never this one.
 */
async function sendViaCloudflareEmail(msg: EmailMessage, config: EmailConfig, event: H3Event): Promise<SendResult> {
  const email = getEmailBinding(event)
  if (!email) {
    throw new Error('Cloudflare Email Sending is not available — add a send_email binding (name "EMAIL") to wrangler.toml and run `wrangler email sending enable <domain>` for your sending domain.')
  }
  const sender = resolveSender(msg, config)
  await assertSharedSenderAllowed(event, config.siteId, sender.address)
  const result = await email.send({
    to: msg.to,
    ...(msg.cc?.length ? { cc: msg.cc } : {}),
    // The binding's runtime validator rejects an EmailAddress object that has `email` but
    // no `name` (the published type marks `name` optional), so only build the object form
    // when there is a display name to put in it.
    from: sender.name ? { email: sender.address, name: sender.name } : sender.address,
    subject: msg.subject,
    html: msg.html,
    text: msg.text,
    ...(msg.replyTo ? { replyTo: msg.replyTo } : {}),
    ...(msg.headers ? { headers: msg.headers } : {}),
    ...(msg.attachments?.length ? {
      attachments: msg.attachments.map(a => ({
        filename: a.filename,
        type: a.contentType,
        disposition: 'attachment' as const,
        content: a.content.slice().buffer,
      })),
    } : {}),
  })
  return { messageId: (result as { messageId?: string } | undefined)?.messageId }
}

/**
 * A customer site on a hosting platform lives at `<name>.<NUXT_HOSTING_SITES_DOMAIN>`.
 * Cloudflare Email Sending is enabled one (sub)domain at a time, at most 30 per zone, so
 * those sites can't each send as their own subdomain; they share the sites domain itself
 * (`noreply@nuxflow.site`, under the site's own name). Returns that domain for such a
 * site, else null.
 */
export function hostingSenderDomain(siteDomain: string): string | null {
  const base = String(useRuntimeConfig().hostingSitesDomain ?? '').trim().toLowerCase()
  return base && siteDomain.toLowerCase().endsWith(`.${base}`) ? base : null
}

/**
 * The From addresses a site's mail goes out from while `email.from_address` is blank —
 * `cloudflare` for the Cloudflare provider (a hosting customer's site shares the sites
 * domain, see loadEmailConfig), `other` for a third-party provider. Settings → Email shows
 * them, so a blank field doesn't look like email isn't set up.
 */
export async function defaultFromAddresses(event: H3Event, siteId: string, siteDomain: string): Promise<{ cloudflare: string; other: string }> {
  const own = `noreply@${siteDomain}`
  const shared = await hostingSenderDomainForSite(event, siteId, siteDomain)
  return { cloudflare: shared ? `noreply@${shared}` : own, other: own }
}

/**
 * hostingSenderDomain() for a site that may have moved to the customer's own domain:
 * its original <name>.<sites domain> address is then kept in `site_domains`, and the site
 * still sends from the shared sites domain (the customer's domain isn't set up for sending).
 */
export async function hostingSenderDomainForSite(event: H3Event, siteId: string, siteDomain: string): Promise<string | null> {
  const direct = hostingSenderDomain(siteDomain)
  if (direct) return direct
  const base = String(useRuntimeConfig().hostingSitesDomain ?? '').trim().toLowerCase()
  if (!base) return null
  const rows = await useDb(event).select({ hostname: siteDomains.hostname }).from(siteDomains).where(eq(siteDomains.siteId, siteId))
  return rows.some(r => r.hostname.endsWith(`.${base}`)) ? base : null
}

/**
 * The `EMAIL` binding sends through the operator's Cloudflare account, where every
 * tenant's domain (and the operator's own) may be enabled for sending — so without a check
 * any site could send as any other. A non-primary site may only send from its own domain
 * (or a subdomain of it) or the shared inbound platform domain it receives mail on. The
 * primary site is the operator's and isn't restricted.
 */
export async function assertSharedSenderAllowed(event: H3Event, siteId: string | undefined, address: string): Promise<void> {
  if (!siteId) return
  const site = await getSiteInfo(event, siteId)
  if (!site || site.isPrimary) return
  const at = address.lastIndexOf('@')
  const localPart = at > 0 ? address.slice(0, at).toLowerCase() : ''
  const senderDomain = address.slice(at + 1).toLowerCase()
  const base = site.domain.replace(/^www\./, '').toLowerCase()
  const platform = String(useRuntimeConfig().inboundEmailDomain ?? '').trim().toLowerCase()
  if (senderDomain === base || senderDomain.endsWith(`.${base}`)) return
  const hostingSender = await hostingSenderDomainForSite(event, siteId, site.domain)
  if ((platform && senderDomain === platform) || (hostingSender && senderDomain === hostingSender)) {
    if (localPart === 'noreply') return
    throw new Error(`Sending from ${address} isn't allowed for this site — shared platform addresses may only send from noreply@${senderDomain}.`)
  }
  throw new Error(`Sending from ${address} isn't allowed for this site — the from address must be on ${base}.`)
}

async function dispatch(config: EmailConfig, msg: EmailMessage, event: H3Event): Promise<SendResult> {
  switch (config.emailProvider) {
    case 'cloudflare':
      return sendViaCloudflareEmail(msg, config, event)
    case 'resend':
      if (!config.resendApiKey) throw new Error('Resend API key is not configured')
      return sendViaResend(msg, config)
    case 'brevo':
      if (!config.brevoApiKey) throw new Error('Brevo API key is not configured')
      return sendViaBrevo(msg, config)
    case 'zepto':
      if (!config.zeptoApiKey) throw new Error('ZeptoMail API key is not configured')
      return sendViaZepto(msg, config)
    case 'console':
    default:
      console.warn('[email] To:', msg.to, ...(msg.cc?.length ? ['| Cc:', msg.cc] : []), '| Subject:', msg.subject)
      console.warn('[email] Body:', msg.text ?? msg.html)
      return {}
  }
}

/**
 * Best-effort email_log write. Never throws — a logging failure must not turn a delivered
 * email into a reported failure, or mask the real error of a failed one.
 */
export type { EmailDeliveryOutcome } from '../../shared/lib/team-types'

/** `datetime('now')`-shaped timestamp (what email_log.created_at holds), `skewSeconds` in the past. */
export function emailLogTimestamp(skewSeconds = 2): string {
  return new Date(Date.now() - skewSeconds * 1000).toISOString().replace('T', ' ').slice(0, 19)
}

/**
 * Whether the most recent email logged for `to` on `siteId` since `since` actually went out.
 * Some sends (the invite / set-password email goes through Better Auth) swallow their own
 * errors, so callers can't see a failure directly; email_log is the one place every send
 * records its outcome. Used to tell an admin "the user was added, but the email didn't go"
 * instead of reporting success for an invite nobody will receive.
 */
export async function lastEmailOutcome(event: H3Event, siteId: string, to: string, since: string): Promise<EmailDeliveryOutcome> {
  const row = await useDb(event).query.emailLog.findFirst({
    where: and(eq(emailLog.siteId, siteId), sql`lower(${emailLog.toAddress}) = ${to.toLowerCase()}`, gte(emailLog.createdAt, since)),
    orderBy: [desc(emailLog.createdAt), desc(emailLog.id)],
    columns: { status: true, error: true, provider: true },
  })
  if (!row) return { sent: false, reason: "The email wasn't sent. Check the Worker logs for details." }
  if (row.status === 'failed') return { sent: false, reason: explainEmailError(row.error ?? '') }
  if (row.provider === 'console') {
    return { sent: false, reason: 'No email provider is set up, so the email was only written to the server log. Choose one in Settings → Email.' }
  }
  return { sent: true }
}

function explainEmailError(error: string): string {
  if (/not a verified address/i.test(error)) {
    return "Cloudflare can only deliver to addresses verified in your Cloudflare account until this site's sending domain is onboarded for Email Sending. Onboard it (Cloudflare dashboard → Email Service → Email Sending), then resend the invite."
  }
  return error || 'The email provider rejected the message.'
}

async function logEmail(event: H3Event, config: EmailConfig, msg: EmailMessage, outcome: { messageId?: string; error?: string }): Promise<void> {
  if (!config.siteId) return
  const category = msg.category ?? 'general'
  // Usage counts what a provider actually accepted — not failures, not console "sends",
  // and not exempt auth/invite/security emails (which must never exhaust monthly quota).
  if (!outcome.error && (config.emailProvider || 'console') !== 'console' && !ALWAYS_SENT_EMAIL_CATEGORIES.has(category)) {
    countUsage(event, 'emails', allRecipients(msg).length, config.siteId)
  }
  try {
    await useDb(event).insert(emailLog).values({
      id: ulid(),
      siteId: config.siteId,
      toAddress: allRecipients(msg).join(', ').slice(0, 500),
      subject: msg.subject.slice(0, 500),
      category: msg.category ?? 'general',
      provider: config.emailProvider || 'console',
      status: outcome.error ? 'failed' : 'sent',
      error: outcome.error?.slice(0, 1000) ?? null,
      providerMessageId: outcome.messageId ?? null,
    })
  }
  catch (err) {
    console.error('[email] Failed to write email_log row:', err)
  }
}

// Never held back by a hosting plan's email allowance: signing in, setting a password,
// accepting an invitation, and security alerts must always reach people.
export const ALWAYS_SENT_EMAIL_CATEGORIES: ReadonlySet<string> = new Set(['auth', 'invite', 'security'])
const HOURLY_HOSTING_EMAIL_BURST_CAP = 100

export async function sendEmailWithConfig(config: EmailConfig, msg: EmailMessage, event: H3Event): Promise<SendResult> {
  const category = msg.category ?? 'general'
  if (config.siteId && !ALWAYS_SENT_EMAIL_CATEGORIES.has(category)) {
    const db = useDb(event)
    const site = await getSiteInfo(event, config.siteId)
    if (site?.emailDisabled) {
      const msgText = 'Outbound email has been disabled for this site by the platform operator.'
      await logEmail(event, config, msg, { error: msgText })
      httpError({ status: 403, message: msgText })
    }
    const check = await checkPlanLimit(db, config.siteId, 'emails', allRecipients(msg).length)
    if (!check.allowed) {
      const error = new PlanLimitError(check)
      await logEmail(event, config, msg, { error: error.message })
      throw error
    }
    const provider = config.emailProvider || 'console'
    if (provider !== 'console') {
      if (site && !site.isPrimary && await isHostingPlatform(db)) {
        const [burst] = await db.select({ n: sql<number>`count(*)` })
          .from(emailLog)
          .where(and(
            eq(emailLog.siteId, config.siteId),
            eq(emailLog.status, 'sent'),
            sql`datetime(${emailLog.createdAt}) > datetime('now', '-1 hour')`,
          ))
        if ((burst?.n ?? 0) >= HOURLY_HOSTING_EMAIL_BURST_CAP) {
          const msgText = 'Hourly outbound email limit reached for this site. Please try again later.'
          await logEmail(event, config, msg, { error: msgText })
          httpError({ status: 429, message: msgText })
        }
      }
    }
  }
  try {
    const result = await dispatch(config, msg, event)
    await logEmail(event, config, msg, { messageId: result.messageId })
    return result
  }
  catch (err) {
    await logEmail(event, config, msg, { error: err instanceof Error ? err.message : String(err) })
    throw err
  }
}

export async function loadEmailConfig(event: H3Event): Promise<EmailConfig> {
  let host = getHeader(event, 'host')?.split(':')[0] ?? 'nuxflow.app'
  if (host === '127.0.0.1' || host === '::1') {
    host = 'localhost'
  }
  const siteId = event.context.siteId ?? undefined
  // Independent settings lookups — parallelized so a cache-miss (first call per isolate
  // per 30s window) costs one round trip's worth of latency instead of several serialized
  // ones. Fires on every email send (password resets, invites, form notifications), so
  // this is a real per-request hot path, not an admin-only rarity.
  const [storedProvider, fromAddress, fromName, resendApiKey, brevoApiKey, zeptoApiKey, siteName, siteInfo] = await Promise.all([
    resolveStringSetting(event, 'email.provider', 'emailProvider'),
    resolveStringSetting(event, 'email.from_address', 'emailFromAddress'),
    resolveStringSetting(event, 'email.from_name'),
    resolveStringSetting(event, 'email.resend_api_key', 'resendApiKey'),
    resolveStringSetting(event, 'email.brevo_api_key', 'brevoApiKey'),
    resolveStringSetting(event, 'email.zepto_api_key', 'zeptoApiKey'),
    siteId ? getSiteName(event, siteId) : Promise.resolve(''),
    siteId ? getSiteInfo(event, siteId).catch(() => null) : Promise.resolve(null),
  ])
  // The default From is the site's own stored domain, not whatever host the request came in
  // on: a hosting billing webhook arrives on the accounts origin, and "noreply@accounts.…"
  // isn't an enabled sending domain (QA BUG-053). The request host only when there's no site.
  const siteDomain = siteInfo?.domain?.replace(/^www\./, '') || host

  // With nothing configured, a site other than the primary one falls back to the shared
  // Cloudflare binding (restricted to its own domain — see assertSharedSenderAllowed)
  // rather than inheriting the operator's provider; resolveSetting() already withholds
  // the env provider/keys from non-primary sites (PLATFORM_ONLY_ENV_KEYS).
  const emailProvider = storedProvider
    || (siteId && getEmailBinding(event) && !(await isPrimarySite(event, siteId)) ? 'cloudflare' : 'console')

  // A hosting customer's site sends from the shared sites domain unless it set its own
  // address (see hostingSenderDomain).
  const hostingSender = !fromAddress && emailProvider === 'cloudflare' && siteId
    ? await hostingSenderDomainForSite(event, siteId, siteInfo?.domain ?? host)
    : null

  return {
    emailProvider,
    fromAddress: hostingSender ? `noreply@${hostingSender}` : fromAddress,
    // An explicit From name wins; otherwise mail goes out under the site's own name
    // ("Acme Bakery <noreply@…>") rather than a bare address, which is both friendlier
    // and better for deliverability.
    fromName: fromName || siteName || undefined,
    resendApiKey,
    brevoApiKey,
    zeptoApiKey,
    domain: siteDomain,
    siteId,
    siteName: siteName || undefined,
  }
}

async function getSiteName(event: H3Event, siteId: string): Promise<string> {
  try {
    const site = await useDb(event).query.sites.findFirst({ where: eq(sites.id, siteId), columns: { name: true } })
    return site?.name ?? ''
  }
  catch {
    return ''
  }
}

export async function sendEmail(event: H3Event, msg: EmailMessage): Promise<SendResult> {
  const config = await loadEmailConfig(event)
  return sendEmailWithConfig(config, msg, event)
}

import { getRequestURL } from 'h3'
import type { H3Event } from 'h3'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { mailingListSubscribers } from '@nuxflow/db/schema'
import { useDb } from './db'
import { resolveSetting, resolveStringSetting } from './settings'
import { loadEmailConfig, sendEmailWithConfig, type EmailConfig } from './email'
import { renderEmailTemplate } from './email-template'
import { signLink, verifyLink } from './signed-links'
import { waitUntil } from './cf-env'
import { queuePluginHook } from './plugin-hooks'
import { parseSignupSettings, signupReward, type SignupReward, type SignupSettings } from '../../shared/lib/signup-prompt'
import { requireSiteId } from './site-context'
import { getClientIp } from './client-ip'
import { IN_LIST_CHUNK } from './db-helpers'
import { chunk } from '../../shared/lib/array'

/**
 * The site's mailing list (`mailing_list_subscribers`): signups from the popup and the
 * Signup box block, double opt-in, unsubscribe, and the optional copy to a Brevo list.
 *
 * Mail to the list goes only through the site's own third-party provider (Resend, Brevo,
 * ZeptoMail) — never Cloudflare's binding, whose terms cover transactional mail only, and
 * never the console fallback, which would silently drop a confirmation and leave the
 * visitor stuck at "pending".
 */

export const SIGNUP_SETTING_KEY = 'mailing_list.signup'

/** A confirmation email isn't resent to the same address more often than this. */
const CONFIRM_RESEND_INTERVAL_MS = 10 * 60_000

export async function getSignupSettings(event: H3Event): Promise<SignupSettings> {
  return parseSignupSettings(await resolveSetting(event, SIGNUP_SETTING_KEY))
}

/** True when the site's email provider can send list mail (a third-party one with its key). */
export function canSendListEmail(config: Pick<EmailConfig, 'emailProvider' | 'resendApiKey' | 'brevoApiKey' | 'zeptoApiKey'>): boolean {
  switch (config.emailProvider) {
    case 'resend': return Boolean(config.resendApiKey)
    case 'brevo': return Boolean(config.brevoApiKey)
    case 'zepto': return Boolean(config.zeptoApiKey)
    default: return false
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase()
}

// ── Signed links ────────────────────────────────────────────────────────────
// HMAC of the row id under the deployment secret, so nothing is stored and a link can't
// be built for someone else's row. Purpose-bound: a confirm token can't unsubscribe.

type LinkPurpose = 'confirm' | 'unsubscribe'

export function subscriberToken(purpose: LinkPurpose, siteId: string, id: string): Promise<string> {
  return signLink('mailing-list', purpose, siteId, id)
}

export async function verifySubscriberToken(purpose: LinkPurpose, siteId: string, id: string, token: string): Promise<boolean> {
  return verifyLink(token, 'mailing-list', purpose, siteId, id)
}

export async function subscriberLink(event: H3Event, purpose: LinkPurpose, siteId: string, id: string): Promise<string> {
  const token = await subscriberToken(purpose, siteId, id)
  const params = new URLSearchParams({ id, token })
  return `${getRequestURL(event).origin}/mailing-list/${purpose}?${params}`
}

/**
 * RFC 8058 one-click target — mail clients POST here directly, with no page in between.
 * Used in the List-Unsubscribe header of the welcome email (and of newsletters, if they
 * are ever added). Confirmation emails aren't list mail and don't need it.
 */
export async function oneClickUnsubscribeUrl(event: H3Event, siteId: string, id: string): Promise<string> {
  const token = await subscriberToken('unsubscribe', siteId, id)
  const params = new URLSearchParams({ id, token })
  return `${getRequestURL(event).origin}/api/public/mailing-list/unsubscribe?${params}`
}

// ── Signing up ──────────────────────────────────────────────────────────────

export interface SignupInput {
  email: string
  name?: string
  source: 'popup' | 'block'
  path?: string
}

export interface SignupOutcome {
  /** What the visitor should see: "check your inbox" or "you're in". */
  status: 'pending' | 'subscribed'
  /** Only for a completed (single opt-in) signup — with double opt-in it waits for the confirm page. */
  reward: SignupReward | null
}

/**
 * Adds or re-adds an address. Answers the same way whether or not the address was already
 * on the list, so the form can't be used to find out who is subscribed.
 */
export async function signUp(event: H3Event, input: SignupInput): Promise<SignupOutcome> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const settings = await getSignupSettings(event)
  const email = normalizeEmail(input.email)
  const name = input.name?.trim().slice(0, 100) || null
  const ip = getClientIp(event) ?? null
  const now = new Date().toISOString()

  const existing = await db.query.mailingListSubscribers.findFirst({
    where: and(eq(mailingListSubscribers.siteId, siteId), eq(mailingListSubscribers.email, email)),
  })

  if (existing?.status === 'subscribed') {
    return { status: 'subscribed', reward: signupReward(settings) }
  }

  const fresh = {
    name: name ?? existing?.name ?? null,
    source: input.source,
    sourcePath: input.path?.slice(0, 500) ?? null,
    consentText: settings.consentText || null,
    ipAddress: ip,
    updatedAt: now,
  }

  // Double opt-in needs a third-party provider to send the confirm link. Without one it is
  // off, as the admin form shows it, or the visitor would wait for an email that never
  // comes (QA BUG-017: a site whose list settings were never saved defaults it to on).
  const doubleOptIn = settings.doubleOptIn && canSendListEmail(await loadEmailConfig(event))
  if (!doubleOptIn) {
    const id = existing?.id ?? ulid()
    if (existing) {
      await db.update(mailingListSubscribers)
        .set({ ...fresh, status: 'subscribed', confirmedAt: now, unsubscribedAt: null })
        .where(and(eq(mailingListSubscribers.id, id), eq(mailingListSubscribers.siteId, siteId)))
    }
    else {
      await db.insert(mailingListSubscribers).values({ id, siteId, email, ...fresh, status: 'subscribed', confirmedAt: now })
        .onConflictDoNothing()
    }
    queueListSync(event, settings, siteId, id)
    queueWelcomeEmail(event, settings, siteId, id, email)
    return { status: 'subscribed', reward: signupReward(settings) }
  }

  const id = existing?.id ?? ulid()
  if (existing) {
    await db.update(mailingListSubscribers)
      .set({ ...fresh, status: 'pending', unsubscribedAt: null })
      .where(and(eq(mailingListSubscribers.id, id), eq(mailingListSubscribers.siteId, siteId)))
  }
  else {
    await db.insert(mailingListSubscribers).values({ id, siteId, email, ...fresh, status: 'pending' })
      .onConflictDoNothing()
  }

  const lastSent = existing?.confirmSentAt ? Date.parse(existing.confirmSentAt) : 0
  if (Date.now() - lastSent >= CONFIRM_RESEND_INTERVAL_MS) {
    // A failed send is logged in email_log and the row stays pending — Admin → Mailing
    // list shows it and can resend once the provider is fixed.
    await sendConfirmationEmail(event, siteId, id, email).catch((err) => {
      console.error('[mailing-list] Confirmation email failed:', err)
    })
  }
  return { status: 'pending', reward: null }
}

/**
 * Sends the double opt-in email. Refuses (throws) unless the site has a third-party email
 * provider set up — list mail never goes out through Cloudflare or the console fallback.
 */
export async function sendConfirmationEmail(event: H3Event, siteId: string, id: string, email: string): Promise<void> {
  const config = await loadEmailConfig(event)
  if (!canSendListEmail(config)) {
    throw new Error('No third-party email provider is set up (Settings → Email), so the confirmation email was not sent.')
  }
  const accentColor = await resolveStringSetting(event, 'theme.primary_color')
  const siteName = config.siteName || config.domain
  const { html, text } = renderEmailTemplate({
    siteName,
    accentColor: typeof accentColor === 'string' ? accentColor : undefined,
    preheader: `One click to finish subscribing to ${siteName}.`,
    heading: 'Please confirm your subscription',
    paragraphs: [`Someone (hopefully you) asked to join the ${siteName} mailing list with this address.`],
    action: { label: 'Yes, subscribe me', url: await subscriberLink(event, 'confirm', siteId, id) },
    footnote: 'If you didn\'t ask for this, ignore this email — you won\'t be added.',
  })
  await sendEmailWithConfig(config, {
    to: email,
    subject: `Confirm your subscription to ${siteName}`,
    html,
    text,
    category: 'mailing_list',
  }, event)
  await useDb(event).update(mailingListSubscribers)
    .set({ confirmSentAt: new Date().toISOString() })
    .where(and(eq(mailingListSubscribers.id, id), eq(mailingListSubscribers.siteId, siteId)))
}

/**
 * "You're subscribed": sent once, when an address joins the list (confirmed, or at once
 * without double opt-in). Its job is the unsubscribe link: every email a list sends must
 * let people leave, and NuxFlow sends no newsletters itself yet. Carries RFC 8058
 * one-click headers too. List mail only goes through a third-party provider, so with none
 * set up nothing is sent (the site then mails its list elsewhere, with that tool's link).
 */
export async function sendWelcomeEmail(event: H3Event, settings: SignupSettings, siteId: string, id: string, email: string): Promise<void> {
  const config = await loadEmailConfig(event)
  if (!canSendListEmail(config)) return
  const accentColor = await resolveStringSetting(event, 'theme.primary_color')
  const siteName = config.siteName || config.domain
  const reward = signupReward(settings)
  const unsubscribeUrl = await subscriberLink(event, 'unsubscribe', siteId, id)
  const { html, text } = renderEmailTemplate({
    siteName,
    accentColor: typeof accentColor === 'string' ? accentColor : undefined,
    preheader: `You're on the ${siteName} mailing list.`,
    heading: "You're subscribed",
    paragraphs: [
      `Thanks for joining the ${siteName} mailing list.`,
      ...(reward?.text ? [reward.text] : []),
    ],
    ...(reward?.url ? { action: { label: reward.label, url: reward.url } } : {}),
    footnote: `Changed your mind? Unsubscribe here: ${unsubscribeUrl}`,
  })
  await sendEmailWithConfig(config, {
    to: email,
    subject: `Welcome to ${siteName}`,
    html,
    text,
    headers: {
      'List-Unsubscribe': `<${await oneClickUnsubscribeUrl(event, siteId, id)}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
    category: 'mailing_list',
  }, event)
}

function queueWelcomeEmail(event: H3Event, settings: SignupSettings, siteId: string, id: string, email: string): void {
  waitUntil(event, sendWelcomeEmail(event, settings, siteId, id, email).catch((err) => {
    console.error('[mailing-list] Welcome email failed:', err)
  }))
}

/** Finishes a double opt-in. Returns null for an unknown row or a bad token. */
export async function confirmSubscriber(event: H3Event, id: string, token: string): Promise<{ reward: SignupReward | null; settings: SignupSettings } | null> {
  const siteId = requireSiteId(event)
  if (!(await verifySubscriberToken('confirm', siteId, id, token))) return null
  const db = useDb(event)
  const row = await db.query.mailingListSubscribers.findFirst({
    where: and(eq(mailingListSubscribers.id, id), eq(mailingListSubscribers.siteId, siteId)),
  })
  if (!row) return null
  const settings = await getSignupSettings(event)
  // Confirming again (a second click) is fine; an old link must not undo an unsubscribe.
  if (row.status === 'pending') {
    const now = new Date().toISOString()
    await db.update(mailingListSubscribers)
      .set({ status: 'subscribed', confirmedAt: now, updatedAt: now })
      .where(and(eq(mailingListSubscribers.id, id), eq(mailingListSubscribers.siteId, siteId)))
    queueListSync(event, settings, siteId, id)
    queueWelcomeEmail(event, settings, siteId, id, row.email)
    queuePluginHook(event, siteId, 'mailing_list.subscribed', {
      subscriberId: id,
      email: row.email,
      source: row.source ?? null,
    })
  }
  else if (row.status === 'unsubscribed') {
    return { reward: null, settings }
  }
  return { reward: signupReward(settings), settings }
}

/** Takes an address off the list. Returns false for an unknown row or a bad token. */
export async function unsubscribe(event: H3Event, id: string, token: string): Promise<boolean> {
  const siteId = requireSiteId(event)
  if (!(await verifySubscriberToken('unsubscribe', siteId, id, token))) return false
  return markUnsubscribed(event, siteId, id)
}

export async function markUnsubscribed(event: H3Event, siteId: string, id: string): Promise<boolean> {
  const db = useDb(event)
  const row = await db.query.mailingListSubscribers.findFirst({
    where: and(eq(mailingListSubscribers.id, id), eq(mailingListSubscribers.siteId, siteId)),
    columns: { status: true },
  })
  if (!row) return false
  if (row.status !== 'unsubscribed') {
    const now = new Date().toISOString()
    await db.update(mailingListSubscribers)
      .set({ status: 'unsubscribed', unsubscribedAt: now, updatedAt: now })
      .where(and(eq(mailingListSubscribers.id, id), eq(mailingListSubscribers.siteId, siteId)))
    queueListSync(event, await getSignupSettings(event), siteId, id)
  }
  return true
}

// ── Brevo list sync ─────────────────────────────────────────────────────────

function queueListSync(event: H3Event, settings: SignupSettings, siteId: string, id: string): void {
  if (!settings.brevoListId) return
  waitUntil(event, syncSubscriberToBrevo(event, settings.brevoListId, siteId, id).catch((err) => {
    console.error('[mailing-list] Brevo sync failed:', err)
  }))
}

/**
 * Copies a row's current state to the site's Brevo contact list: subscribed → added
 * (or updated), anything else → removed from the list. Records the outcome on the row so
 * Admin → Mailing list can show failures.
 */
export async function syncSubscriberToBrevo(event: H3Event, listId: number, siteId: string, id: string): Promise<void> {
  const db = useDb(event)
  const row = await db.query.mailingListSubscribers.findFirst({
    where: and(eq(mailingListSubscribers.id, id), eq(mailingListSubscribers.siteId, siteId)),
  })
  if (!row || row.status === 'pending') return

  const apiKey = await resolveStringSetting(event, 'email.brevo_api_key', 'brevoApiKey')
  let error: string | null = null
  if (!apiKey) {
    error = 'No Brevo API key is set (Settings → Email).'
  }
  else {
    const headers = { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' }
    const res = row.status === 'subscribed'
      ? await fetch('https://api.brevo.com/v3/contacts', {
          method: 'POST',
          headers,
          body: JSON.stringify({
            email: row.email,
            listIds: [listId],
            updateEnabled: true,
            ...(row.name ? { attributes: { FIRSTNAME: row.name } } : {}),
          }),
        })
      : await fetch(`https://api.brevo.com/v3/contacts/lists/${listId}/contacts/remove`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ emails: [row.email] }),
        })
    // Removing an address that was never on the list is a 400 "already removed" — not a failure.
    if (!res.ok && !(row.status !== 'subscribed' && res.status === 400)) {
      error = `Brevo ${res.status}: ${(await res.text()).slice(0, 300)}`
    }
  }

  await db.update(mailingListSubscribers)
    .set(error ? { syncError: error } : { syncedAt: new Date().toISOString(), syncError: null })
    .where(and(eq(mailingListSubscribers.id, id), eq(mailingListSubscribers.siteId, siteId)))
}

/**
 * Removes an address from a Brevo contact list (used on GDPR erasure, so a deleted
 * subscriber doesn't remain on the external list). Ignores 400/404 ("not on list").
 */
export async function removeEmailFromBrevoList(event: H3Event, listId: number, email: string): Promise<void> {
  const apiKey = await resolveStringSetting(event, 'email.brevo_api_key', 'brevoApiKey')
  if (!apiKey) return
  const res = await fetch(`https://api.brevo.com/v3/contacts/lists/${listId}/contacts/remove`, {
    method: 'POST',
    headers: { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ emails: [normalizeEmail(email)] }),
  })
  if (!res.ok && res.status !== 400 && res.status !== 404) {
    throw new Error(`Brevo ${res.status}: ${(await res.text()).slice(0, 300)}`)
  }
}

// ── Admin helpers ───────────────────────────────────────────────────────────

export async function subscriberCounts(event: H3Event, siteId: string): Promise<Record<'pending' | 'subscribed' | 'unsubscribed', number>> {
  const rows = await useDb(event)
    .select({ status: mailingListSubscribers.status, n: sql<number>`count(*)` })
    .from(mailingListSubscribers)
    .where(eq(mailingListSubscribers.siteId, siteId))
    .groupBy(mailingListSubscribers.status)
  const counts = { pending: 0, subscribed: 0, unsubscribed: 0 }
  for (const r of rows) counts[r.status] = Number(r.n)
  return counts
}


// ── Adding people by hand (QA GAP-014) ──────────────────────────────────────
// An admin adds one address, or imports a list from an old provider. Only addresses not
// on the list yet are added: someone who unsubscribed (or is waiting to confirm) is never
// put back by hand — that stays the person's own choice. The admin confirms these people
// agreed to hear from the site; that statement and who made it are kept as the consent
// record. No email is sent (no confirm link, no welcome reward) — they're already on board.

export const MAX_MANUAL_SUBSCRIBERS = 1000
/** Rows per INSERT: 9 bound columns each, under D1's 100-parameter cap. */
const MANUAL_INSERT_ROWS = 10
/** Brevo copies made right away; more wait for the next change to each row. */
const MANUAL_SYNC_LIMIT = 200

export interface ManualSubscriber { email: string; name?: string | null }
export interface ManualAddResult { added: number; alreadyListed: number; invalid: number }

const PLAIN_EMAIL_RE = /^[^\s@<>"]+@[^\s@<>".]+(?:\.[^\s@<>".]+)+$/

export async function addSubscribersByHand(event: H3Event, people: ManualSubscriber[], opts: { source: 'admin' | 'import'; addedBy: string }): Promise<ManualAddResult & { ids: string[] }> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const now = new Date().toISOString()
  const consentText = `Added by ${opts.addedBy} on ${now.slice(0, 10)}, who confirmed these people agreed to get emails from this site.`

  // De-duplicate within the list itself, and set aside what isn't an address.
  const wanted = new Map<string, string | null>()
  let invalid = 0
  for (const p of people.slice(0, MAX_MANUAL_SUBSCRIBERS)) {
    const email = normalizeEmail(p.email ?? '')
    if (!email || email.length > 254 || !PLAIN_EMAIL_RE.test(email)) {
      invalid++
      continue
    }
    if (!wanted.has(email)) wanted.set(email, p.name?.trim().slice(0, 100) || null)
  }

  const emails = [...wanted.keys()]
  const existing = new Set<string>()
  for (const part of chunk(emails, IN_LIST_CHUNK)) {
    const rows = await db.select({ email: mailingListSubscribers.email }).from(mailingListSubscribers)
      .where(and(eq(mailingListSubscribers.siteId, siteId), inArray(mailingListSubscribers.email, part)))
    for (const r of rows) existing.add(r.email)
  }

  const rows = emails.filter(e => !existing.has(e)).map(email => ({
    id: ulid(),
    siteId,
    email,
    name: wanted.get(email) ?? null,
    status: 'subscribed' as const,
    source: opts.source,
    consentText,
    confirmedAt: now,
    updatedAt: now,
  }))
  // At most 100 statements for the largest list, well under D1's 1,000 a request.
  for (const part of chunk(rows, MANUAL_INSERT_ROWS)) {
    await db.insert(mailingListSubscribers).values(part).onConflictDoNothing()
  }

  const settings = await getSignupSettings(event)
  if (settings.brevoListId && rows.length) {
    const listId = settings.brevoListId
    const toSync = rows.slice(0, MANUAL_SYNC_LIMIT).map(r => r.id)
    waitUntil(event, (async () => {
      for (const id of toSync) {
        await syncSubscriberToBrevo(event, listId, siteId, id).catch((err) => {
          console.error('[mailing-list] Brevo sync failed:', err)
        })
      }
    })())
  }

  return { added: rows.length, alreadyListed: existing.size, invalid, ids: rows.map(r => r.id) }
}

import { getRequestURL } from 'h3'
import type { H3Event } from 'h3'
import { and, asc, eq, gte, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { classPasses, classPassHoldings, eventRsvps, orders, taxonomies, taxonomyTerms } from '@nuxflow/db/schema'
import { useDb, type Db } from './db'
import { resolveStringSetting } from './settings'
import { resolveStripeProvider } from './payments/resolve'
import { refundPayment, withPendingOrder } from './orders'
import { toMinorUnits } from '../../shared/lib/money'
import { normalizeEmail } from './mailing-list'
import { signLink, verifyLink } from './signed-links'
import { requireSiteId } from './site-context'
import { sendTemplatedEmail } from './email-template'
import { getContentTermIds, getTermIdsWithAncestors } from './taxonomy'
import { IN_LIST_CHUNK } from './db-helpers'
import { bookingCheckoutOptions } from './booking-checkout'
import type { PaymentExtras } from '../../shared/lib/booking-types'

/**
 * Class passes: a block of sessions bought in one go. A holding belongs to an email address
 * and not an account, because visitors buy without signing up. So spending a credit always
 * needs proof of the address, through a link sent to it; typing an address is never enough.
 */

export type ClassPassRow = typeof classPasses.$inferSelect
export type HoldingRow = typeof classPassHoldings.$inferSelect

/** How long a link to someone's bookings and passes works. */
const ACCESS_LINK_DAYS = 7

/**
 * Whether a site can take card payments for bookings. The webhook secret counts: without
 * it a visitor could pay and never get the place, so checkout isn't offered at all.
 */
export async function bookingPaymentsReady(event: H3Event): Promise<boolean> {
  const [key, secret] = await Promise.all([
    resolveStringSetting(event, 'payments.stripe_secret_key', 'stripeSecretKey'),
    resolveStringSetting(event, 'payments.stripe_webhook_secret', 'stripeWebhookSecret'),
  ])
  return Boolean(key && secret)
}

/** Where a system email's links point: a cron run has no request to take the address from. */
export function bookingOrigin(event: H3Event): string {
  return event.context.publicOrigin ?? getRequestURL(event).origin
}

// ── Which classes a pass is for ─────────────────────────────────────────────

/** Sessions one place on a class costs: `event_pass_credits`, or 1. */
export function passCreditsPerPlace(item: { eventPassCredits?: number | null }): number {
  return Math.max(1, item.eventPassCredits ?? 1)
}

/**
 * Whether a pass (or a holding, which copies the pass's terms) can be spent on a class with
 * these terms. No terms on the pass: any class. `classTermIds` must include the class's
 * terms' ancestors (classPassTermIds()), so a pass for a parent covers its sub-terms.
 */
export function passCoversClass(allowedTermIds: string[] | null | undefined, classTermIds: readonly string[]): boolean {
  if (!allowedTermIds?.length) return true
  return allowedTermIds.some(id => classTermIds.includes(id))
}

/** A class's terms with their ancestors, for passCoversClass(). */
export async function classPassTermIds(db: Db, siteId: string, itemId: string): Promise<string[]> {
  return getTermIdsWithAncestors(db, siteId, await getContentTermIds(db, itemId))
}

/** Term names by id (this site's only), for saying what a pass is for. */
export async function termNamesById(db: Db, siteId: string, ids: readonly string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids)].slice(0, IN_LIST_CHUNK)
  if (unique.length === 0) return new Map()
  const rows = await db.select({ id: taxonomyTerms.id, name: taxonomyTerms.name })
    .from(taxonomyTerms)
    .innerJoin(taxonomies, eq(taxonomies.id, taxonomyTerms.taxonomyId))
    .where(and(inArray(taxonomyTerms.id, unique), eq(taxonomies.siteId, siteId)))
  return new Map(rows.map(r => [r.id, r.name]))
}

/** What a pass is for, in words: its terms' names. Empty: any class. */
export function passOnlyFor(allowedTermIds: string[] | null | undefined, names: Map<string, string>): string[] {
  return (allowedTermIds ?? []).map(id => names.get(id)).filter((n): n is string => Boolean(n))
}

/** Whether any pass on sale could be used for this class. */
export async function passOnSaleFor(db: Db, siteId: string, classTermIds: readonly string[]): Promise<boolean> {
  const passes = await db.query.classPasses.findMany({
    where: and(eq(classPasses.siteId, siteId), eq(classPasses.isActive, true)),
    columns: { allowedTermIds: true },
    limit: 200,
  })
  return passes.some(p => passCoversClass(p.allowedTermIds, classTermIds))
}

/**
 * Whether an address has bought anything from this site: a pass (even one given at the
 * desk), a paid order, or a booking paid for in any way. Intro offers are for everyone else.
 */
export async function hasBoughtBefore(db: Db, siteId: string, email: string): Promise<boolean> {
  const address = normalizeEmail(email)
  const [holding, order, booking] = await Promise.all([
    db.query.classPassHoldings.findFirst({ where: and(eq(classPassHoldings.siteId, siteId), eq(classPassHoldings.email, address)), columns: { id: true } }),
    db.query.orders.findFirst({ where: and(eq(orders.siteId, siteId), eq(orders.email, address), inArray(orders.status, ['paid', 'partially_refunded', 'refunded'])), columns: { id: true } }),
    db.query.eventRsvps.findFirst({ where: and(eq(eventRsvps.siteId, siteId), eq(eventRsvps.email, address), isNotNull(eventRsvps.paymentStatus)), columns: { id: true } }),
  ])
  return Boolean(holding || order || booking)
}

// ── Credits ─────────────────────────────────────────────────────────────────

export function creditsLeft(holding: Pick<HoldingRow, 'creditsTotal' | 'creditsUsed'>): number {
  return Math.max(0, holding.creditsTotal - holding.creditsUsed)
}

/**
 * Takes credits from one of an address's passes, the one expiring soonest first. A pass has
 * to still be valid when the class happens, not just today, and be for this kind of class
 * (`classTermIds`, see passCoversClass()). All from one pass: splitting a booking across two
 * would make giving them back a lot harder for little gain. Null when no pass has enough.
 * The update's own condition stops two bookings spending the same credit.
 */
export async function spendCredits(db: Db, siteId: string, email: string, credits: number, startsAt: string | null, classTermIds: readonly string[]): Promise<string | null> {
  const address = normalizeEmail(email)
  const valid = startsAt
    ? or(isNull(classPassHoldings.expiresAt), gte(classPassHoldings.expiresAt, startsAt))
    : undefined
  const holdings = await db.query.classPassHoldings.findMany({
    where: and(eq(classPassHoldings.siteId, siteId), eq(classPassHoldings.email, address), eq(classPassHoldings.status, 'active'), valid),
    // Nulls (never expires) last, so credits that can run out are used first.
    orderBy: [sql`${classPassHoldings.expiresAt} is null`, asc(classPassHoldings.expiresAt), asc(classPassHoldings.createdAt)],
    limit: 50,
  })
  for (const holding of holdings) {
    if (creditsLeft(holding) < credits || !passCoversClass(holding.allowedTermIds, classTermIds)) continue
    const [taken] = await db.update(classPassHoldings)
      .set({ creditsUsed: sql`${classPassHoldings.creditsUsed} + ${credits}`, updatedAt: new Date().toISOString() })
      .where(and(
        eq(classPassHoldings.id, holding.id),
        eq(classPassHoldings.siteId, siteId),
        eq(classPassHoldings.status, 'active'),
        sql`${classPassHoldings.creditsTotal} - ${classPassHoldings.creditsUsed} >= ${credits}`,
      ))
      .returning({ id: classPassHoldings.id })
    if (taken) return taken.id
  }
  return null
}

/**
 * Whether sessions on a holding can still be spent: not refunded and not expired. Credits
 * given back to one that can't are real but useless, and the email must say so.
 */
export async function holdingStillUsable(db: Db, siteId: string, holdingId: string, now: Date = new Date()): Promise<boolean> {
  const holding = await db.query.classPassHoldings.findFirst({
    where: and(eq(classPassHoldings.id, holdingId), eq(classPassHoldings.siteId, siteId)),
    columns: { status: true, expiresAt: true },
  })
  if (!holding || holding.status !== 'active') return false
  const expires = holding.expiresAt ? Date.parse(holding.expiresAt) : Number.NaN
  return Number.isNaN(expires) || expires > now.getTime()
}

export async function returnCredits(db: Db, siteId: string, holdingId: string, credits: number): Promise<void> {
  await db.update(classPassHoldings)
    .set({ creditsUsed: sql`max(0, ${classPassHoldings.creditsUsed} - ${credits})`, updatedAt: new Date().toISOString() })
    .where(and(eq(classPassHoldings.id, holdingId), eq(classPassHoldings.siteId, siteId)))
}

// ── Buying ──────────────────────────────────────────────────────────────────

export interface PassBuyer {
  email: string
  name: string
}

/** Sends a visitor to Stripe for a pass. The holding is only made when the payment arrives. */
export async function createPassCheckout(event: H3Event, pass: ClassPassRow, buyer: PassBuyer): Promise<string> {
  const siteId = requireSiteId(event)
  const stripe = await resolveStripeProvider(event)
  if (!stripe || !(await bookingPaymentsReady(event))) httpError({ status: 503, message: 'Online payments aren\'t available right now.' })
  const origin = bookingOrigin(event)
  const email = normalizeEmail(buyer.email)
  if (pass.introOnly && await hasBoughtBefore(useDb(event), siteId, email)) {
    httpError({ status: 409, message: 'This offer is for first-time customers only.', data: { code: 'intro_only' } })
  }
  let url: string | null
  try {
    const description = `${pass.credits} ${pass.credits === 1 ? 'session' : 'sessions'}`
    const order = {
      email,
      name: buyer.name,
      currency: pass.currency,
      lines: [{ kind: 'pass' as const, refId: pass.id, name: pass.name, description, quantity: 1, unitMinor: toMinorUnits(pass.price, pass.currency) }],
    }
    const checkoutOptions = await bookingCheckoutOptions(event)
    const session = await withPendingOrder(event, order, ({ id: orderId }) => stripe.createPaymentCheckout({
      ...checkoutOptions,
      customerEmail: email,
      item: {
        name: pass.name,
        description,
        amount: pass.price,
        currency: pass.currency,
        quantity: 1,
      },
      successUrl: `${origin}/booking/thanks?type=pass`,
      cancelUrl: `${origin}/booking/passes`,
      metadata: { nuxflowKind: 'pass', siteId, passId: pass.id, email, name: buyer.name.slice(0, 100), orderId },
    }))
    url = session.url
  }
  catch (err) {
    console.error('[class-passes] Checkout failed:', err)
    httpError({ status: 502, message: 'We couldn\'t reach the payment provider. Please try again in a few minutes.' })
  }
  if (!url) httpError({ status: 502, message: 'We couldn\'t reach the payment provider. Please try again in a few minutes.' })
  return url
}

function expiryFrom(validDays: number | null, now: Date = new Date()): string | null {
  return validDays ? new Date(now.getTime() + validDays * 86_400_000).toISOString() : null
}

/**
 * Records a paid pass. Safe to call for the same session twice: the unique index keeps one
 * holding per session, and the return value says whether this call made it. The price and
 * credits come from the pass row, except the amount, which is what Stripe actually took.
 */
export async function recordPassPurchase(db: Db, siteId: string, input: {
  passId: string
  email: string
  name: string
  amountPaid: number
  currency: string
  sessionId: string
  paymentIntentId: string | null
  extras?: PaymentExtras
}): Promise<{ holding: HoldingRow; created: boolean } | null> {
  const pass = await db.query.classPasses.findFirst({ where: and(eq(classPasses.id, input.passId), eq(classPasses.siteId, siteId)) })
  // Bought, then deleted before the webhook arrived. They've paid, so the caller refunds it.
  if (!pass) return null
  const [row] = await db.insert(classPassHoldings).values({
    id: ulid(),
    siteId,
    passId: pass.id,
    passName: pass.name,
    email: normalizeEmail(input.email),
    name: input.name,
    creditsTotal: pass.credits,
    expiresAt: expiryFrom(pass.validDays),
    allowedTermIds: pass.allowedTermIds?.length ? pass.allowedTermIds : null,
    amountPaid: input.amountPaid,
    currency: input.currency,
    stripeSessionId: input.sessionId,
    stripePaymentIntentId: input.paymentIntentId,
    amountDiscount: input.extras?.amountDiscount ?? null,
    discountCode: input.extras?.discountCode ?? null,
    amountTax: input.extras?.amountTax ?? null,
  }).onConflictDoNothing().returning()
  if (row) return { holding: row, created: true }
  const existing = await db.query.classPassHoldings.findFirst({
    where: and(eq(classPassHoldings.siteId, siteId), eq(classPassHoldings.stripeSessionId, input.sessionId)),
  })
  return existing ? { holding: existing, created: false } : null
}

/** A pass added by the team, such as one sold at the front desk. No money moves here. */
export async function grantPass(db: Db, siteId: string, pass: ClassPassRow, buyer: PassBuyer): Promise<HoldingRow> {
  const [row] = await db.insert(classPassHoldings).values({
    id: ulid(),
    siteId,
    passId: pass.id,
    passName: pass.name,
    email: normalizeEmail(buyer.email),
    name: buyer.name,
    creditsTotal: pass.credits,
    expiresAt: expiryFrom(pass.validDays),
    allowedTermIds: pass.allowedTermIds?.length ? pass.allowedTermIds : null,
    amountPaid: 0,
    currency: pass.currency,
  }).returning()
  return row!
}

/**
 * Refunds the credits nobody has used, at the share of the price they cost. What's already
 * been used stays paid for, and the pass can't be spent afterwards. A pass the team added by
 * hand has no payment behind it, so it's only closed.
 */
export async function refundUnusedCredits(event: H3Event, holding: HoldingRow): Promise<{ refunded: number }> {
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const left = creditsLeft(holding)
  if (holding.status !== 'active' || left === 0) conflict('This pass has no unused credits to refund.')

  const paidBack = Math.round(((holding.amountPaid - holding.amountRefunded) * left / holding.creditsTotal) * 100) / 100
  if (holding.stripePaymentIntentId && paidBack > 0) {
    try {
      await refundPayment(event, {
        paymentIntentId: holding.stripePaymentIntentId,
        amountMinor: toMinorUnits(paidBack, holding.currency),
        currency: holding.currency,
        idempotencyKey: `pass-refund-${holding.id}-${holding.creditsUsed}`,
        reason: 'Unused credits refunded',
      })
    }
    catch (err) {
      console.error('[class-passes] Refund failed:', err)
      httpError({ status: 502, message: err instanceof Error ? `Stripe refused the refund: ${err.message}` : 'Stripe refused the refund.' })
    }
  }
  await db.update(classPassHoldings)
    .set({
      status: 'refunded',
      amountRefunded: sql`${classPassHoldings.amountRefunded} + ${paidBack}`,
      updatedAt: new Date().toISOString(),
    })
    .where(and(eq(classPassHoldings.id, holding.id), eq(classPassHoldings.siteId, siteId)))
  return { refunded: holding.stripePaymentIntentId ? paidBack : 0 }
}

// ── A visitor's own bookings, without an account ────────────────────────────

export function bookingAccessToken(siteId: string, email: string, expires: number): Promise<string> {
  return signLink('booking-access', siteId, email, expires)
}

export async function verifyBookingAccess(siteId: string, email: string, expires: number, token: string): Promise<boolean> {
  if (!Number.isFinite(expires) || expires < Date.now()) return false
  return verifyLink(token, 'booking-access', siteId, normalizeEmail(email), expires)
}

export async function bookingAccessLink(event: H3Event, email: string): Promise<string> {
  const address = normalizeEmail(email)
  const expires = Date.now() + ACCESS_LINK_DAYS * 86_400_000
  const token = await bookingAccessToken(requireSiteId(event), address, expires)
  return `${bookingOrigin(event)}/booking/my?${new URLSearchParams({ email: address, expires: String(expires), token })}`
}

export async function sendPassPurchasedEmail(event: H3Event, holding: HoldingRow): Promise<void> {
  const validity = holding.expiresAt
    ? `Use them by ${new Date(holding.expiresAt).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}.`
    : 'They don\'t expire.'
  await sendTemplatedEmail(event, {
    to: holding.email,
    subject: `Your ${holding.passName}`,
    category: 'event_rsvp',
    template: {
      heading: 'Thanks, your pass is ready',
      paragraphs: [
        `You have ${holding.creditsTotal} ${holding.creditsTotal === 1 ? 'session' : 'sessions'} on your ${holding.passName}. ${validity}`,
        `To book, choose "Use my pass" on a class and enter this email address. We'll send a link to confirm each booking, so nobody else can use your sessions.`,
      ],
      action: { label: 'See my bookings and passes', url: await bookingAccessLink(event, holding.email) },
    },
  })
}

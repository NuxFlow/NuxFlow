import type { H3Event } from 'h3'
import { and, eq, inArray } from 'drizzle-orm'
import { ulid } from 'ulid'
import { eventRsvps } from '@nuxflow/db/schema'
import type { HeldIntake } from '@nuxflow/db/schema'
import { releaseHeldIntake } from '../booking-intake'
import { eventHasStarted, formatEventWhen, parseStoredDate } from '@nuxflow/canvas/events'
import { useDb, type Db } from '../db'
import { normalizeEmail } from '../mailing-list'
import { queuePluginHook } from '../plugin-hooks'
import { publicPathForItem } from '../seo'
import { requireSiteId } from '../site-context'
import { getStripeProvider, resolveStripeProvider } from '../payments/resolve'
import { bookingOrigin, bookingPaymentsReady, classPassTermIds, holdingStillUsable, passCreditsPerPlace, returnCredits, spendCredits } from '../class-passes'
import { withPendingOrder } from '../orders'
import { bookingCheckoutOptions } from '../booking-checkout'
import { toMinorUnits } from '../../../shared/lib/money'
import type { BookingMethod, CancelTerms, RsvpAnswer, RsvpLinkDetails, RsvpLinkResult } from '../../../shared/lib/booking-types'
import { canSendRsvpEmail, notifyTeam, type RsvpEmail, sendRsvpEmail } from './emails'
import { setRsvpStatus } from './organiser'
import { holdSeats, placeRsvp } from './seats'
import { CHECKOUT_MINUTES, EMAIL_RESEND_INTERVAL_MS, HOLD_MS, type LinkPurpose, rsvpLink, type RsvpRow, verifyRsvpToken } from './shared'
import { eventTimes, getRsvpEvent, isPaidEvent, rsvpIsClosed, type RsvpSlot, slotForRow } from './slots'

// ── A visitor's booking ─────────────────────────────────────────────────────

export interface RsvpInput {
  email: string
  name: string
  seats: number
  /** Paid events only: how they want to pay. */
  method?: BookingMethod
  /** Intake-form answers, saved as a submission once this booking is confirmed. */
  intake?: HeldIntake | null
}

/** Everything about a previous attempt that a new one starts over. */
export const FRESH_BOOKING = {
  status: 'pending',
  cancelledAt: null,
  holdExpiresAt: null,
  paymentStatus: null,
  amountPaid: null,
  currency: null,
  stripeSessionId: null,
  stripePaymentIntentId: null,
  passHoldingId: null,
  creditsSpent: 0,
  reminderSentAt: null,
  secondReminderSentAt: null,
  intake: null,
} as const

/** Sends someone to Stripe for seats already kept for them. */
async function openCheckout(event: H3Event, slot: RsvpSlot, row: Pick<RsvpRow, 'id' | 'email' | 'seats'> & { name?: string }): Promise<string> {
  const siteId = requireSiteId(event)
  const stripe = await getStripeProvider(event)
  const origin = bookingOrigin(event)
  const when = formatEventWhen(eventTimes(slot), slot.timeZone, slot.locale)
  const dateQuery = slot.occurrenceDate ? `?date=${slot.occurrenceDate}` : ''
  const currency = slot.eventCurrency || 'USD'
  const order = {
    email: row.email,
    name: row.name ?? '',
    currency,
    lines: [{ kind: 'booking' as const, refId: slot.id, recordId: row.id, name: slot.title, description: when, quantity: row.seats, unitMinor: toMinorUnits(slot.eventPrice ?? 0, currency) }],
  }
  const checkoutOptions = await bookingCheckoutOptions(event)
  const session = await withPendingOrder(event, order, ({ id: orderId }) => stripe.createPaymentCheckout({
    ...checkoutOptions,
    customerEmail: row.email,
    item: {
      name: slot.title,
      description: when,
      amount: slot.eventPrice ?? 0,
      currency,
      quantity: row.seats,
    },
    successUrl: `${origin}/booking/thanks?type=class`,
    cancelUrl: `${origin}${publicPathForItem({ slug: slot.slug }, slot.locale)}${dateQuery}`,
    metadata: { nuxflowKind: 'booking', siteId, rsvpId: row.id, orderId },
    expiresInMinutes: CHECKOUT_MINUTES,
  }))
  await useDb(event).update(eventRsvps)
    .set({ stripeSessionId: session.id, paymentMethod: 'card', updatedAt: new Date().toISOString() })
    .where(and(eq(eventRsvps.id, row.id), eq(eventRsvps.siteId, siteId)))
  if (!session.url) throw new Error('Stripe returned no checkout address')
  return session.url
}

/**
 * Takes a booking. With email, the answer is 'pending' whether or not the address was
 * already on the list, so the form can't be used to find out who is coming; someone
 * already booked gets their details again by email instead. A card booking that gets seats
 * is the one exception: it's `checkout`, with where to pay.
 */
export async function submitRsvp(event: H3Event, item: RsvpSlot, input: RsvpInput): Promise<RsvpAnswer> {
  if (rsvpIsClosed(item)) httpError({ status: 409, message: 'RSVPs for this event are closed.' })
  if (item.eventRsvpCapacity != null && input.seats > item.eventRsvpCapacity) {
    validationError(`This event only has ${item.eventRsvpCapacity} ${item.eventRsvpCapacity === 1 ? 'place' : 'places'} in total.`)
  }

  const db = useDb(event)
  const siteId = requireSiteId(event)
  const email = normalizeEmail(input.email)
  const name = input.name.trim().slice(0, 100)
  const now = new Date().toISOString()
  const paid = isPaidEvent(item)
  const method: BookingMethod | null = paid ? input.method ?? 'card' : null

  if (method === 'card' && !(await bookingPaymentsReady(event))) {
    httpError({ status: 503, message: 'Online payments aren\'t available right now.' })
  }
  if (method === 'pass' && item.eventPassesAllowed === false) validationError('This event can\'t be booked with a class pass.')

  const existing = await db.query.eventRsvps.findFirst({
    where: and(eq(eventRsvps.contentItemId, item.id), eq(eventRsvps.occurrenceDate, item.occurrenceDate), eq(eventRsvps.email, email), eq(eventRsvps.siteId, siteId)),
  })
  const withEmail = await canSendRsvpEmail(event)
  const lastSent = existing?.confirmSentAt ? Date.parse(existing.confirmSentAt) : 0
  const mayEmail = Date.now() - lastSent >= EMAIL_RESEND_INTERVAL_MS

  if (method === 'pass' && !withEmail) httpError({ status: 503, message: 'Class passes can\'t be used right now.' })

  if (existing?.status === 'confirmed' || existing?.status === 'waitlist' || existing?.status === 'offered') {
    if (!withEmail) return { status: existing.status === 'offered' ? 'waitlist' : existing.status }
    if (mayEmail) {
      const kind: RsvpEmail = existing.status === 'offered' ? 'offer' : existing.status
      await sendRsvpEmail(event, item, existing, kind).catch((err) => {
        console.error('[event-rsvp] Reminder email failed:', err)
      })
      await db.update(eventRsvps).set({ confirmSentAt: now })
        .where(and(eq(eventRsvps.id, existing.id), eq(eventRsvps.siteId, siteId)))
    }
    return { status: 'pending' }
  }

  // Back from a checkout they didn't finish. If that one has been paid after all, its webhook
  // is on the way and a second charge would be wrong; otherwise close it, so a payment can't
  // land on it once this attempt has moved on.
  if (existing?.status === 'held' && existing.stripeSessionId) {
    const stripe = await resolveStripeProvider(event)
    const old = await stripe?.getCheckoutSession(existing.stripeSessionId).catch(() => null)
    if (old?.status === 'complete') return { status: 'pending' }
    if (old?.status === 'open') await stripe?.expireCheckoutSession(old.id).catch(() => null)
  }

  const id = existing?.id ?? ulid()
  const startsAt = item.eventStartAt
  if (existing) {
    await db.update(eventRsvps)
      .set({ ...FRESH_BOOKING, name, seats: input.seats, paymentMethod: method, startsAt, intake: input.intake ?? null, updatedAt: now })
      .where(and(eq(eventRsvps.id, id), eq(eventRsvps.siteId, siteId)))
  }
  else {
    await db.insert(eventRsvps)
      .values({ id, siteId, contentItemId: item.id, occurrenceDate: item.occurrenceDate, startsAt, email, name, seats: input.seats, status: 'pending', paymentMethod: method, intake: input.intake ?? null })
      .onConflictDoNothing()
  }

  if (method === 'card' && await holdSeats(db, siteId, item, id)) {
    try {
      return { status: 'checkout', url: await openCheckout(event, item, { id, email, name, seats: input.seats }) }
    }
    catch (err) {
      console.error('[event-rsvp] Checkout failed:', err)
      await db.update(eventRsvps)
        .set({ status: 'cancelled', cancelledAt: now, holdExpiresAt: null, updatedAt: now })
        .where(and(eq(eventRsvps.id, id), eq(eventRsvps.siteId, siteId)))
      httpError({ status: 502, message: 'We couldn\'t reach the payment provider. Please try again in a few minutes.' })
    }
  }

  // A waitlist on a paid event works by emailing an offer, which can't happen with no email.
  if (paid && !withEmail) httpError({ status: 409, message: 'This date is full.' })

  if (!withEmail) {
    const status = await placeRsvp(db, siteId, item, id, 'confirmed')
    if (status) notifyTeam(event, item, `New RSVP: ${item.title}`, `${name} (${input.seats}) ${status === 'waitlist' ? 'joined the waitlist' : 'is coming'}.`)
    if (status === 'confirmed') announceBooking(event, item, { id, occurrenceDate: item.occurrenceDate, name, email, seats: input.seats }, 'booking.created')
    return { status: status === 'waitlist' ? 'waitlist' : 'confirmed' }
  }

  if (mayEmail) {
    try {
      await sendRsvpEmail(event, item, { id, email, seats: input.seats }, method === 'pass' ? 'confirm_pass' : 'confirm')
    }
    catch (err) {
      // Unlike a list signup, someone is counting on this place: say so and let them retry.
      console.error('[event-rsvp] Confirmation email failed:', err)
      httpError({ status: 502, message: 'We couldn\'t send your confirmation email. Please try again in a few minutes.' })
    }
    await db.update(eventRsvps).set({ confirmSentAt: now })
      .where(and(eq(eventRsvps.id, id), eq(eventRsvps.siteId, siteId)))
  }
  return { status: 'pending' }
}

function linkResult(item: RsvpSlot, status: RsvpLinkResult['status'], extra: Partial<RsvpLinkResult> = {}): RsvpLinkResult {
  const dateQuery = item.occurrenceDate ? `?date=${item.occurrenceDate}` : ''
  return {
    status,
    title: item.title,
    when: formatEventWhen(eventTimes(item), item.timeZone, item.locale),
    path: `${publicPathForItem({ slug: item.slug }, item.locale)}${dateQuery}`,
    ...extra,
  }
}

export async function rowFromLink(event: H3Event, purpose: LinkPurpose, id: string, token: string): Promise<{ row: RsvpRow; item: RsvpSlot } | null> {
  const siteId = requireSiteId(event)
  if (!(await verifyRsvpToken(purpose, siteId, id, token))) return null
  const db = useDb(event)
  const row = await db.query.eventRsvps.findFirst({
    where: and(eq(eventRsvps.id, id), eq(eventRsvps.siteId, siteId)),
  })
  const series = row ? await getRsvpEvent(db, siteId, row.contentItemId) : null
  return row && series ? { row, item: slotForRow(series, row) } : null
}

// Paying with a pass, from a link that proved the address: credits go first, because if
// anything then fails they can be given back, where seats given away can't be charged for.

/**
 * Tells plugins and webhooks a place was booked or given up. Every path that confirms a
 * booking sends `booking.created`, and cancelling a confirmed one sends `booking.cancelled`.
 */
export function announceBooking(
  event: H3Event,
  item: Pick<RsvpSlot, 'id' | 'title'>,
  row: Pick<RsvpRow, 'id' | 'occurrenceDate' | 'name' | 'email' | 'seats'>,
  hook: 'booking.created' | 'booking.cancelled',
): void {
  if (hook === 'booking.created') releaseHeldIntake(event, 'rsvp', requireSiteId(event), row.id)
  queuePluginHook(event, requireSiteId(event), hook, {
    kind: 'event',
    rsvpId: row.id,
    eventId: item.id,
    eventTitle: item.title,
    occurrenceDate: row.occurrenceDate,
    name: row.name,
    email: row.email,
    seats: row.seats,
  })
}

async function markPaidByPass(db: Db, siteId: string, rowId: string, holdingId: string, credits: number, now: string) {
  await db.update(eventRsvps)
    .set({ paymentMethod: 'pass', paymentStatus: 'paid', passHoldingId: holdingId, creditsSpent: credits, holdExpiresAt: null, updatedAt: now })
    .where(and(eq(eventRsvps.id, rowId), eq(eventRsvps.siteId, siteId)))
}

/** The button on the emailed confirm page. Null for an unknown row or a bad token. */
export async function confirmRsvp(event: H3Event, id: string, token: string): Promise<RsvpLinkResult | null> {
  const found = await rowFromLink(event, 'confirm', id, token)
  if (!found) return null
  const { row, item } = found
  const siteId = requireSiteId(event)
  // A second click is fine, and an old link must not undo a cancellation.
  if (row.status !== 'pending') {
    return linkResult(item, row.status, row.status === 'offered' ? { payUrl: await rsvpLink(event, 'pay', siteId, row.id) } : {})
  }
  if (rsvpIsClosed(item)) return linkResult(item, 'closed')

  const db = useDb(event)

  if (row.paymentMethod === 'pass') {
    const credits = row.seats * passCreditsPerPlace(item)
    const holdingId = await spendCredits(db, siteId, row.email, credits, item.eventStartAt, await classPassTermIds(db, siteId, item.id))
    if (!holdingId) return linkResult(item, 'no_pass')
    const status = await placeRsvp(db, siteId, item, id, 'confirmed')
    if (status !== 'confirmed') {
      await returnCredits(db, siteId, holdingId, credits)
      if (!status) return linkResult(item, row.status)
    }
    else {
      await markPaidByPass(db, siteId, id, holdingId, credits, new Date().toISOString())
    }
    await sendRsvpEmail(event, item, row, status === 'confirmed' ? 'paid' : 'waitlist').catch((err) => {
      console.error('[event-rsvp] Confirmed email failed:', err)
    })
    notifyTeam(event, item, `New booking: ${item.title}`, `${row.name} (${row.seats}) ${status === 'waitlist' ? 'joined the waitlist' : 'used a class pass'}.`)
    if (status === 'confirmed') announceBooking(event, item, row, 'booking.created')
    return linkResult(item, status)
  }

  const paid = isPaidEvent(item)
  const status = await placeRsvp(db, siteId, item, id, paid ? 'offered' : 'confirmed')
  if (!status) return linkResult(item, row.status)
  const email: RsvpEmail = status === 'offered' ? 'offer' : status
  await sendRsvpEmail(event, item, row, email).catch((err) => {
    console.error('[event-rsvp] Confirmed email failed:', err)
  })
  notifyTeam(event, item, `New RSVP: ${item.title}`, `${row.name} (${row.seats}) ${status === 'waitlist' ? 'joined the waitlist' : 'is coming'}.`)
  if (status === 'confirmed') announceBooking(event, item, row, 'booking.created')
  return linkResult(item, status, status === 'offered' ? { payUrl: await rsvpLink(event, 'pay', siteId, row.id) } : {})
}

/** What a visitor gets back if they cancel now. The organiser cancelling always gives it all back. */
export function cancellationTerms(item: RsvpSlot, row: Pick<RsvpRow, 'paymentStatus' | 'paymentMethod'>, now: Date = new Date()): CancelTerms {
  if (row.paymentStatus !== 'paid' || !row.paymentMethod || row.paymentMethod === 'door') return { refund: null, tooLate: false, deadline: null }
  const start = parseStoredDate(item.eventStartAt)
  const hours = item.eventCancelHours ?? 0
  const deadline = start ? new Date(start.getTime() - hours * 3_600_000) : null
  const inTime = !deadline || now.getTime() < deadline.getTime()
  return {
    refund: inTime ? row.paymentMethod : null,
    tooLate: !inTime,
    deadline: deadline && hours > 0 ? deadline.toISOString() : null,
  }
}

/** A pass booking whose pass has since expired or been refunded gets nothing usable back. */
async function passTermsChecked(db: Db, siteId: string, row: Pick<RsvpRow, 'passHoldingId'>, terms: CancelTerms): Promise<CancelTerms> {
  if (terms.refund !== 'pass' || !row.passHoldingId) return terms
  return await holdingStillUsable(db, siteId, row.passHoldingId) ? terms : { ...terms, refund: null, passExpired: true }
}

function holdEnds(row: Pick<RsvpRow, 'holdExpiresAt'>): number {
  return parseStoredDate(row.holdExpiresAt)?.getTime() ?? 0
}

/** What the cancel and pay pages show before anything is pressed. Null for a bad link. */
export async function describeRsvpLink(event: H3Event, purpose: 'cancel' | 'pay', id: string, token: string): Promise<RsvpLinkDetails | null> {
  const found = await rowFromLink(event, purpose, id, token)
  if (!found) return null
  const { row, item } = found
  const offerOpen = row.status === 'offered' && holdEnds(row) > Date.now()
  const started = purpose === 'cancel' && row.status !== 'cancelled' && eventHasStarted(eventTimes(item), item.timeZone)
  return {
    ...linkResult(item, started ? 'started' : row.status),
    seats: row.seats,
    creditsSpent: row.creditsSpent,
    terms: await passTermsChecked(useDb(event), requireSiteId(event), row, cancellationTerms(item, row)),
    amount: isPaidEvent(item) ? (item.eventPrice ?? 0) * row.seats : null,
    currency: item.eventCurrency || 'USD',
    canPayByCard: offerOpen && await bookingPaymentsReady(event),
    canUsePass: offerOpen && item.eventPassesAllowed !== false,
    holdExpiresAt: offerOpen ? row.holdExpiresAt : null,
  }
}

/** The buttons on the page an offer's email links to. Null for a bad link. */
export async function payForOffer(event: H3Event, id: string, token: string, method: BookingMethod): Promise<RsvpLinkResult | null> {
  const found = await rowFromLink(event, 'pay', id, token)
  if (!found) return null
  const { row, item } = found
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const now = new Date()
  const nowIso = now.toISOString()
  const live = row.status === 'offered' && holdEnds(row) > now.getTime()
  // Clicked back in from a checkout they abandoned: the offer is still theirs.
  const resuming = row.status === 'held' && holdEnds(row) > now.getTime()
  if (!live && !resuming) return linkResult(item, row.status === 'confirmed' ? 'confirmed' : 'closed')
  if (rsvpIsClosed(item)) return linkResult(item, 'closed')

  // Back from a checkout they didn't finish. If it was paid after all, the webhook books
  // them; otherwise close it, so it can't take money once they've paid another way.
  if (resuming && row.stripeSessionId) {
    const stripe = await resolveStripeProvider(event)
    const old = await stripe?.getCheckoutSession(row.stripeSessionId).catch(() => null)
    if (old?.status === 'complete') return linkResult(item, 'confirmed')
    if (old?.status === 'open') await stripe?.expireCheckoutSession(old.id).catch(() => null)
  }

  if (method === 'pass') {
    if (item.eventPassesAllowed === false) validationError('This event can\'t be booked with a class pass.')
    const credits = row.seats * passCreditsPerPlace(item)
    const holdingId = await spendCredits(db, siteId, row.email, credits, item.eventStartAt, await classPassTermIds(db, siteId, item.id))
    if (!holdingId) return linkResult(item, 'no_pass')
    const [claimed] = await db.update(eventRsvps)
      .set({ status: 'confirmed', confirmedAt: row.confirmedAt ?? nowIso, updatedAt: nowIso })
      .where(and(eq(eventRsvps.id, id), eq(eventRsvps.siteId, siteId), inArray(eventRsvps.status, ['offered', 'held'])))
      .returning({ id: eventRsvps.id })
    if (!claimed) {
      await returnCredits(db, siteId, holdingId, credits)
      return linkResult(item, 'closed')
    }
    await markPaidByPass(db, siteId, id, holdingId, credits, nowIso)
    await sendRsvpEmail(event, item, row, 'paid').catch(err => console.error('[event-rsvp] Confirmed email failed:', err))
    notifyTeam(event, item, `New booking: ${item.title}`, `${row.name} (${row.seats}) used a class pass.`)
    announceBooking(event, item, row, 'booking.created')
    return linkResult(item, 'confirmed')
  }

  if (!(await bookingPaymentsReady(event))) httpError({ status: 503, message: 'Online payments aren\'t available right now.' })
  // What's left of the offer, or long enough for the checkout if that's more.
  const offerEnd = holdEnds(row)
  await db.update(eventRsvps)
    .set({ status: 'held', holdExpiresAt: new Date(Math.max(offerEnd, now.getTime() + HOLD_MS)).toISOString(), updatedAt: nowIso })
    .where(and(eq(eventRsvps.id, id), eq(eventRsvps.siteId, siteId)))
  try {
    return linkResult(item, 'checkout', { url: await openCheckout(event, item, row) })
  }
  catch (err) {
    console.error('[event-rsvp] Checkout failed:', err)
    // Back to how it was, so the offer isn't lost to a provider outage.
    await db.update(eventRsvps)
      .set({ status: 'offered', holdExpiresAt: new Date(offerEnd).toISOString(), updatedAt: nowIso })
      .where(and(eq(eventRsvps.id, id), eq(eventRsvps.siteId, siteId)))
    httpError({ status: 502, message: 'We couldn\'t reach the payment provider. Please try again in a few minutes.' })
  }
}

/** The button on the emailed cancel page. Null for an unknown row or a bad token. */
export async function cancelRsvp(event: H3Event, id: string, token: string): Promise<RsvpLinkResult | null> {
  const found = await rowFromLink(event, 'cancel', id, token)
  if (!found) return null
  const { row, item } = found
  // Once it has begun, the booking is a record of who came: the organiser can still change it.
  if (row.status !== 'cancelled' && eventHasStarted(eventTimes(item), item.timeZone)) return linkResult(item, 'started')
  if (row.status !== 'cancelled') {
    const { refund } = cancellationTerms(item, row)
    await setRsvpStatus(event, row, 'cancelled', { refund: Boolean(refund) })
    notifyTeam(event, item, `Booking cancelled: ${item.title}`, `${row.name} (${row.seats}) can no longer come.`)
  }
  return linkResult(item, 'cancelled')
}

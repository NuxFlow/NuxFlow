/**
 * One-to-one appointments through the routes: free times from the hours, booking with an
 * emailed confirm link, no overlaps (gap after each included), card payments through the
 * webhook, refunds on cancelling, the team's list and the day-before reminders. Stripe and
 * the email provider are the only things not real here.
 */
import type * as HostingPlans from '../../server/utils/hosting-plans'
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { H3Event } from 'h3'
import type * as SettingsModule from '../../server/utils/settings'
import { and, eq } from 'drizzle-orm'
import { addDays } from '@nuxflow/canvas/events'
import { appointments, formSubmissions, forms, siteSettings } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedContentItem, seedContentType, seedRole, seedSetting, seedSite, seedUser } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))
vi.mock('../../server/utils/rate-limit', () => ({ rateLimit: vi.fn().mockResolvedValue(undefined) }))

const { mockSend, stripe, mockFetchIcal, mockPlanFeature, mockHook } = vi.hoisted(() => ({
  mockSend: vi.fn().mockResolvedValue({ messageId: 'm-1' }),
  mockPlanFeature: vi.fn(),
  mockHook: vi.fn(),
  mockFetchIcal: vi.fn(),
  stripe: {
    createPaymentCheckout: vi.fn(),
    getCheckoutSession: vi.fn(),
    expireCheckoutSession: vi.fn(),
    refundPayment: vi.fn(),
  },
}))
vi.mock('../../server/utils/email', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendEmailWithConfig: mockSend,
}))
vi.mock('../../server/utils/plugin-hooks', async importOriginal => ({
  ...await importOriginal<Record<string, unknown>>(),
  queuePluginHook: mockHook,
}))
vi.mock('../../server/utils/hosting-plans', async importOriginal => ({
  ...await importOriginal<typeof HostingPlans>(),
  requirePlanFeature: mockPlanFeature,
}))
vi.mock('../../server/utils/availability', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fetchIcal: mockFetchIcal,
}))
vi.mock('../../server/utils/payments/stripe', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  StripeProvider: vi.fn().mockImplementation(function () { return stripe }),
}))
vi.mock('../../server/utils/settings', async (importOriginal) => {
  const original = await importOriginal<typeof SettingsModule>()
  return {
    ...original,
    resolveStringSetting: async (event: H3Event, key: string, envKey?: string) => {
      if (key === 'payments.stripe_secret_key' || key === 'payments.stripe_webhook_secret') return 'configured'
      return original.resolveStringSetting(event, key, envKey)
    },
  }
})

const { default: getRoute } = await import('../../server/routes/_nuxflow/appointments.get')
const { default: postRoute } = await import('../../server/routes/_nuxflow/appointments.post')
const { default: icsRoute } = await import('../../server/routes/_nuxflow/appointment-ics/[id]')
const { appointmentToken } = await import('../../server/utils/appointments/shared')
const { listAppointmentsFor } = await import('../../server/utils/appointments/reminders')
const { handleOneOffCheckoutCompleted } = await import('../../server/utils/booking-webhooks')
const { sendAppointmentReminders } = await import('../../server/scheduled/appointment-reminders')
const { syncAppointmentBusyCalendars } = await import('../../server/scheduled/appointment-busy-sync')
const { normalizeAppointmentSetting } = await import('../../server/utils/appointments/shared')
const { saveSetting } = await import('../../server/utils/settings')
const { default: staffFeedRoute } = await import('../../server/routes/_nuxflow/appointments.ics')
const { staffCalendarLink } = await import('../../server/utils/appointments/shared')

type Handler = (e: H3Event) => Promise<unknown>
type Row = typeof appointments.$inferSelect
interface Free { days: Array<{ date: string; times: Array<{ start: string; time: string }> }>; service: { price: number | null } }

const SITE = 'site-appt-01'
const db = () => getCurrentTestDb()
const today = new Date().toISOString().slice(0, 10)
const at = (days: number, time: string) => `${addDays(today, days)}T${time}:00.000Z`
let editorId: string
let seq = 0

function ev(opts: { userId?: string; body?: unknown; query?: Record<string, string>; params?: Record<string, string> } = {}) {
  return createMockEvent({
    siteId: SITE,
    session: opts.userId ? { user: { id: opts.userId, name: 'U', email: 'staff@appt.test' } } : undefined,
    body: opts.body,
    query: opts.query,
    params: opts.params,
    method: opts.body !== undefined ? 'POST' : 'GET',
    headers: { 'host': 'appt.localhost', 'sec-fetch-site': 'same-origin' },
  }) as unknown as H3Event
}

const free = (block: string, from?: string) => (getRoute as Handler)(ev({ query: { path: 'massage', block, ...(from ? { from } : {}) } })) as Promise<Free>
const timesOn = async (block: string, days: number) => (await free(block)).days.find(d => d.date === addDays(today, days))?.times.map(t => t.time) ?? []
const book = (block: string, start: string, address = `v${++seq}@visitors.test`) =>
  (postRoute as Handler)(ev({ body: { action: 'book', path: 'massage', block, start, name: 'Vic', email: address } })) as Promise<{ status: string; id: string; url?: string }>
const rowOf = async (id: string) => (await db().query.appointments.findFirst({ where: eq(appointments.id, id) })) as Row
const linkPost = async (action: 'confirm' | 'cancel', id: string) =>
  (postRoute as Handler)(ev({ body: { action, id, token: await appointmentToken(action, SITE, id) } })) as Promise<{ status: string; refund?: boolean }>
const subjects = () => mockSend.mock.calls.map(c => (c[1] as { subject?: string }).subject)

beforeAll(async () => {
  await initTestDb()
  await seedSite(db(), { id: SITE, domain: 'appt.localhost', timezone: 'UTC' })
  editorId = await seedUser(db(), { email: 'editor@appt.test' })
  await seedRole(db(), editorId, SITE, 'editor')
  await seedSetting(db(), SITE, 'email.provider', 'resend')
  await seedSetting(db(), SITE, 'email.resend_api_key', 're_test_key')
  const every = [{ open: '09:00', close: '17:00' }]
  await seedSetting(db(), SITE, 'appointments.settings', {
    useOpeningHours: false,
    hours: { mon: every, tue: every, wed: every, thu: every, fri: every, sat: every, sun: every },
    daysOff: [{ from: addDays(today, 20), to: addDays(today, 21) }],
  })
  const type = await seedContentType(db(), SITE, { slug: 'page', name: 'Page' })
  const base = { duration: 60, step: 60, noticeHours: 0, daysAhead: 30 }
  await seedContentItem(db(), SITE, type, {
    slug: 'massage',
    title: 'Massage',
    content: {
      type: 'canvas',
      blocks: [
        { id: 'free', type: 'canvas-appointment', props: { ...base, serviceName: 'Chat', buffer: 30 } },
        { id: 'paid', type: 'canvas-appointment', props: { ...base, serviceName: 'Massage', price: 50, currency: 'GBP', cancelHours: 24 } },
        { id: 'online', type: 'canvas-appointment', props: { ...base, serviceName: 'Video call', location: 'Online video call', joinLink: 'https://meet.test/room-1', visitorTime: true } },
      ],
    },
  })
})
afterAll(teardownTestDb)

beforeEach(() => {
  mockSend.mockClear()
  for (const fn of Object.values(stripe)) fn.mockReset()
  stripe.createPaymentCheckout.mockImplementation(async () => ({ id: `cs_${++seq}`, url: `https://checkout.stripe.test/${seq}` }))
  stripe.refundPayment.mockResolvedValue({ id: 're_1' })
  stripe.expireCheckoutSession.mockResolvedValue({ status: 'expired' })
  mockPlanFeature.mockReset().mockResolvedValue(undefined)
})

describe('appointments', () => {
  it('offers whole appointments inside the hours, and nothing on days off', async () => {
    expect(await timesOn('free', 3)).toEqual(['09:00', '10:00', '11:00', '12:00', '13:00', '14:00', '15:00', '16:00'])
    const later = await free('free', addDays(today, 15))
    expect(later.days.find(d => d.date === addDays(today, 20))?.times).toEqual([])
    expect(later.service.price).toBeNull()
  })

  it('keeps a free time while the visitor confirms by email, then books it', async () => {
    const answer = await book('free', at(3, '09:00'))
    expect(answer.status).toBe('pending')
    expect(subjects()).toContain('Confirm your appointment: Chat')
    // Kept: 09:00 is gone, and so is 10:00, inside the 30-minute gap after it.
    expect(await timesOn('free', 3)).toEqual(['11:00', '12:00', '13:00', '14:00', '15:00', '16:00'])

    const confirmed = await linkPost('confirm', answer.id)
    expect(confirmed.status).toBe('confirmed')
    expect((await rowOf(answer.id)).status).toBe('confirmed')
    expect(subjects()).toContain('Booked: Chat')
  })

  it('offers a pending appointment a confirm link on the person’s own list', async () => {
    const address = 'mylist@visitors.test'
    const answer = await book('free', at(4, '09:00'), address)
    const [listed] = await listAppointmentsFor(ev(), address)
    expect(listed).toMatchObject({ id: answer.id, status: 'pending' })
    expect(listed!.confirmUrl).toContain(`do=confirm&id=${answer.id}`)
    await linkPost('confirm', answer.id)
    const [after] = await listAppointmentsFor(ev(), address)
    expect(after).toMatchObject({ status: 'confirmed', confirmUrl: null })
  })

  it('never lets two people have overlapping times', async () => {
    await expect(book('free', at(3, '09:00'))).rejects.toMatchObject({ statusCode: 409 })
    // The paid service has no gap of its own, but the free one's gap after 09:00 still counts.
    await expect(book('paid', at(3, '10:00'))).rejects.toMatchObject({ statusCode: 409 })
    // A time that isn't on the grid can't be sent.
    await expect(book('free', at(3, '11:30'))).rejects.toMatchObject({ statusCode: 422 })
  })

  it('gives an "add to calendar" file behind a signed link', async () => {
    const [row] = await db().select().from(appointments).where(and(eq(appointments.siteId, SITE), eq(appointments.status, 'confirmed')))
    const ics = await (icsRoute as Handler)(ev({ params: { id: row!.id }, query: { token: await appointmentToken('ics', SITE, row!.id) } })) as string
    expect(ics).toContain('SUMMARY:Chat')
    await expect((icsRoute as Handler)(ev({ params: { id: row!.id }, query: { token: 'f'.repeat(64) } }))).rejects.toMatchObject({ statusCode: 404 })
  })

  it('frees the time when the visitor cancels', async () => {
    const answer = await book('free', at(4, '14:00'))
    await linkPost('confirm', answer.id)
    expect(await timesOn('free', 4)).not.toContain('14:00')
    expect((await linkPost('cancel', answer.id)).status).toBe('cancelled')
    expect(await timesOn('free', 4)).toContain('14:00')
  })

  it('takes card payments: held at Stripe, booked by the webhook, refunded on an in-time cancel', async () => {
    const answer = await book('paid', at(6, '11:00'))
    expect(answer).toMatchObject({ status: 'checkout', url: expect.stringContaining('checkout.stripe.test') })
    const held = await rowOf(answer.id)
    expect(held.status).toBe('held')
    const args = stripe.createPaymentCheckout.mock.calls[0]![0] as { item: { amount: number }; metadata: Record<string, string> }
    expect(args.item.amount).toBe(50)

    await handleOneOffCheckoutCompleted(ev(), {
      id: held.stripeSessionId!, mode: 'payment', payment_status: 'paid', payment_intent: 'pi_appt_1', amount_total: 5000, currency: 'gbp', metadata: args.metadata,
    })
    const booked = await rowOf(answer.id)
    expect(booked).toMatchObject({ status: 'confirmed', paymentStatus: 'paid', stripePaymentIntentId: 'pi_appt_1' })
    expect(subjects()).toContain('Booked: Massage')

    const cancelled = await linkPost('cancel', answer.id)
    expect(cancelled).toMatchObject({ status: 'cancelled', refund: true })
    expect(stripe.refundPayment).toHaveBeenCalled()
    expect((await rowOf(answer.id)).paymentStatus).toBe('refunded')
  })

  it('refunds a payment that lands after the time went to someone else', async () => {
    const answer = await book('paid', at(7, '15:00'))
    const held = await rowOf(answer.id)
    const args = stripe.createPaymentCheckout.mock.calls[0]![0] as { metadata: Record<string, string> }
    // Their checkout ran out and someone else booked the time.
    await db().update(appointments).set({ holdExpiresAt: new Date(Date.now() - 60_000).toISOString() }).where(eq(appointments.id, answer.id))
    const other = await book('free', at(7, '15:00'))
    await linkPost('confirm', other.id)

    await handleOneOffCheckoutCompleted(ev(), {
      id: held.stripeSessionId!, mode: 'payment', payment_status: 'paid', payment_intent: 'pi_appt_late', amount_total: 5000, currency: 'gbp', metadata: args.metadata,
    })
    expect(await rowOf(answer.id)).toMatchObject({ status: 'cancelled', paymentStatus: 'refunded' })
    expect(stripe.refundPayment).toHaveBeenCalled()
    expect(subjects()).toContain('We\'ve refunded you: Massage')
  })

  it('lists appointments for the team, who can cancel them', async () => {
    await expect((getRoute as Handler)(ev({ query: { team: 'upcoming' } }))).rejects.toMatchObject({ statusCode: 401 })
    const list = await (getRoute as Handler)(ev({ userId: editorId, query: { team: 'upcoming' } })) as { appointments: Array<{ id: string; status: string; service: string }> }
    const live = list.appointments.filter(a => a.status === 'confirmed')
    expect(live.length).toBeGreaterThan(0)
    const res = await (postRoute as Handler)(ev({ userId: editorId, body: { action: 'team-cancel', id: live[0]!.id } })) as { refunded: boolean }
    expect(res.refunded).toBe(false)
    expect((await rowOf(live[0]!.id)).status).toBe('cancelled')
    expect(subjects()).toContain('Cancelled: Chat')
  })

  it('sends one reminder the day before', async () => {
    const id = `appt-${++seq}`
    const start = new Date(Date.now() + 5 * 3_600_000)
    await db().insert(appointments).values({
      id, siteId: SITE, contentItemId: 'x', blockId: 'free', serviceName: 'Chat', email: 'soon@visitors.test', name: 'Soon',
      startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 3_600_000).toISOString(), blockedUntil: new Date(start.getTime() + 3_600_000).toISOString(),
      status: 'confirmed', confirmedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    })
    expect(await sendAppointmentReminders()).toMatchObject({ reminded: 1 })
    expect(await sendAppointmentReminders()).toMatchObject({ reminded: 0 })
    expect(subjects()).toContain('Reminder: Chat')
  })

  it('sends no reminder for an appointment booked less than 12 hours before it starts', async () => {
    const start = new Date(Date.now() + 6 * 3_600_000)
    await db().insert(appointments).values({
      id: `appt-${++seq}`, siteId: SITE, contentItemId: 'x', blockId: 'free', serviceName: 'Late', email: 'late@visitors.test', name: 'Late',
      startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 3_600_000).toISOString(), blockedUntil: new Date(start.getTime() + 3_600_000).toISOString(),
      status: 'confirmed', confirmedAt: new Date(Date.now() - 3_600_000).toISOString(),
    })
    expect(await sendAppointmentReminders()).toMatchObject({ reminded: 0 })
    expect(subjects()).not.toContain('Reminder: Late')
  })

  it('times reminders by the site’s settings: none first, a second one close to the start', async () => {
    const where = and(eq(siteSettings.siteId, SITE), eq(siteSettings.key, 'appointments.settings'))
    const [stored] = await db().select({ value: siteSettings.value }).from(siteSettings).where(where)
    await db().update(siteSettings).set({ value: { ...(stored!.value as object), reminderHours: 0, secondReminderHours: 3 } }).where(where)
    try {
      const add = async (hours: number, name: string) => {
        const start = new Date(Date.now() + hours * 3_600_000)
        await db().insert(appointments).values({
          id: `appt-${++seq}`, siteId: SITE, contentItemId: 'x', blockId: 'free', serviceName: name, email: `${name.toLowerCase()}@visitors.test`, name,
          startsAt: start.toISOString(), endsAt: new Date(start.getTime() + 3_600_000).toISOString(), blockedUntil: new Date(start.getTime() + 3_600_000).toISOString(),
          status: 'confirmed', confirmedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
        })
      }
      await add(10, 'Later') // inside the old day-before window: no first reminder now
      await add(2, 'Close') // inside the 3-hour second reminder
      expect(await sendAppointmentReminders()).toMatchObject({ reminded: 1 })
      expect(subjects()).toContain('Reminder: Close')
      expect(subjects()).not.toContain('Reminder: Later')
      expect(await sendAppointmentReminders()).toMatchObject({ reminded: 0 })
    }
    finally {
      await db().update(siteSettings).set({ value: stored!.value }).where(where)
    }
  })

  it('sends one thank-you after an appointment, only when switched on and only for recent ones', async () => {
    const where = and(eq(siteSettings.siteId, SITE), eq(siteSettings.key, 'appointments.settings'))
    const [stored] = await db().select({ value: siteSettings.value }).from(siteSettings).where(where)
    const add = async (endedHoursAgo: number, name: string, status: 'confirmed' | 'cancelled' = 'confirmed') => {
      const end = new Date(Date.now() - endedHoursAgo * 3_600_000)
      await db().insert(appointments).values({
        id: `appt-${++seq}`, siteId: SITE, contentItemId: 'x', blockId: 'free', serviceName: name, email: `${name.toLowerCase()}@visitors.test`, name,
        startsAt: new Date(end.getTime() - 3_600_000).toISOString(), endsAt: end.toISOString(), blockedUntil: end.toISOString(),
        status, confirmedAt: new Date(Date.now() - 5 * 86_400_000).toISOString(),
      })
    }
    await add(3, 'Done')
    await add(1, 'Recent') // not yet: 2 hours after
    await add(24 * 5, 'Old') // too long ago to start thanking
    await add(3, 'Called', 'cancelled')
    mockSend.mockClear()
    // Off by default.
    expect(await sendAppointmentReminders()).toMatchObject({ followedUp: 0 })

    await saveSetting(ev(), 'appointments.settings', { ...(stored!.value as object), followUp: { enabled: true, hoursAfter: 2, message: 'Thanks for visiting!\n\nSee you again.', reviewUrl: 'https://reviews.test/us' } })
    try {
      expect(await sendAppointmentReminders()).toMatchObject({ followedUp: 1 })
      // Earlier tests' bookings may get their reminders in the same run.
      expect(subjects().filter(x => x?.startsWith('Thank you'))).toEqual(['Thank you: Done'])
      const sent = mockSend.mock.calls.map(c => c[1] as { subject: string; html: string }).find(m => m.subject === 'Thank you: Done')!
      expect(sent.html).toContain('https://reviews.test/us')
      expect(sent.html).toContain('See you again.')
      expect(await sendAppointmentReminders()).toMatchObject({ followedUp: 0 })
    }
    finally {
      await saveSetting(ev(), 'appointments.settings', stored!.value)
    }
  })

  it('never thanks someone who said no: when booking, from the email, or with their mail app', async () => {
    const where = and(eq(siteSettings.siteId, SITE), eq(siteSettings.key, 'appointments.settings'))
    const [stored] = await db().select({ value: siteSettings.value }).from(siteSettings).where(where)
    const ended = async (email: string) => {
      const id = `appt-${++seq}`
      const end = new Date(Date.now() - 3 * 3_600_000)
      await db().insert(appointments).values({
        id, siteId: SITE, contentItemId: 'x', blockId: 'free', serviceName: 'Facial', email, name: 'Vic',
        startsAt: new Date(end.getTime() - 3_600_000).toISOString(), endsAt: end.toISOString(), blockedUntil: end.toISOString(),
        status: 'confirmed', confirmedAt: new Date(Date.now() - 5 * 86_400_000).toISOString(),
      })
      return id
    }
    const thanked = async () => {
      mockSend.mockClear()
      await sendAppointmentReminders()
      return mockSend.mock.calls.map(c => c[1] as { subject: string; to: string; text: string; headers?: Record<string, string> }).filter(m => m.subject.startsWith('Thank you'))
    }
    expect(await free('free')).toMatchObject({ followUp: false })
    await saveSetting(ev(), 'appointments.settings', { ...(stored!.value as object), followUp: { enabled: true, hoursAfter: 2 } })
    try {
      // Only then does the booking form offer the choice.
      expect(await free('free')).toMatchObject({ followUp: true })

      // Said no on one booking: an earlier or later one doesn't get it either.
      const booked = await (postRoute as Handler)(ev({ body: { action: 'book', path: 'massage', block: 'free', start: at(5, '09:00'), name: 'Vic', email: 'No@visitors.test', noFollowUp: true } })) as { id: string }
      expect((await rowOf(booked.id)).followUpOptOutAt).toBeTruthy()
      expect((await rowOf((await book('free', at(5, '11:00'), 'yes@visitors.test')).id)).followUpOptOutAt).toBeNull()
      await ended('no@visitors.test')
      const first = await ended('yes@visitors.test')
      const other = await ended('app@visitors.test')
      const sent = await thanked()
      expect(sent.map(m => m.to).sort()).toEqual(['app@visitors.test', 'yes@visitors.test'])

      // The link in the email: described first, and only the button stops them.
      const mail = sent.find(m => m.to === 'yes@visitors.test')!
      const link = new URL(/https?:\/\/\S+do=stop-follow-up\S+/.exec(mail.text)![0])
      const token = link.searchParams.get('token')!
      expect(link.searchParams.get('id')).toBe(first)
      const describe = () => (getRoute as Handler)(ev({ query: { do: 'stop-follow-up', id: first, token } }))
      expect(await describe()).toMatchObject({ stopped: false })
      expect(await (postRoute as Handler)(ev({ body: { action: 'stop-follow-up', id: first, token } }))).toMatchObject({ stopped: true })
      expect(await describe()).toMatchObject({ stopped: true })
      // It says no to thank-yous, and nothing else.
      expect((await rowOf(first)).status).toBe('confirmed')
      await expect((postRoute as Handler)(ev({ body: { action: 'cancel', id: first, token } }))).rejects.toMatchObject({ statusCode: 404 })
      await expect((postRoute as Handler)(ev({ body: { action: 'stop-follow-up', id: other, token } }))).rejects.toMatchObject({ statusCode: 404 })

      // The mail app's Unsubscribe button: a bare form post, everything in the address.
      const appToken = await appointmentToken('stop-follow-up', SITE, other)
      expect(await (postRoute as Handler)(ev({ query: { do: 'stop-follow-up', id: other, token: appToken }, body: { 'List-Unsubscribe': 'One-Click' } }))).toEqual({ stopped: true })
      await expect((postRoute as Handler)(ev({ query: { do: 'stop-follow-up', id: other, token: 'wrong' }, body: {} }))).rejects.toMatchObject({ statusCode: 404 })

      for (const email of ['no', 'yes', 'app']) await ended(`${email}@visitors.test`)
      expect(await thanked()).toEqual([])
    }
    finally {
      await saveSetting(ev(), 'appointments.settings', stored!.value)
    }
  })

  it('holds an unconfirmed free booking for 15 minutes', async () => {
    const answer = await book('free', at(11, '09:00'))
    const row = await rowOf(answer.id)
    const left = Date.parse(row.holdExpiresAt!) - Date.now()
    expect(left).toBeGreaterThan(14 * 60_000)
    expect(left).toBeLessThanOrEqual(15 * 60_000)
  })

  it('closes the checkout when a held booking is cancelled, and refunds a payment that lands anyway', async () => {
    const answer = await book('paid', at(12, '11:00'))
    const held = await rowOf(answer.id)
    const args = stripe.createPaymentCheckout.mock.calls[0]![0] as { metadata: Record<string, string> }

    await (postRoute as Handler)(ev({ userId: editorId, body: { action: 'team-cancel', id: answer.id } }))
    expect(stripe.expireCheckoutSession).toHaveBeenCalledWith(held.stripeSessionId)

    // The visitor had already paid: the cancelled booking isn't brought back.
    mockSend.mockClear()
    await handleOneOffCheckoutCompleted(ev(), {
      id: held.stripeSessionId!, mode: 'payment', payment_status: 'paid', payment_intent: 'pi_appt_after_cancel', amount_total: 5000, currency: 'gbp', metadata: args.metadata,
    })
    expect(await rowOf(answer.id)).toMatchObject({ status: 'cancelled', paymentStatus: 'refunded' })
    expect(stripe.refundPayment).toHaveBeenCalled()
    expect(subjects()).toContain('Cancelled: Massage')
    expect(subjects()).not.toContain('Booked: Massage')
    expect(await timesOn('paid', 12)).toContain('11:00')
  })

  it('tells plugins and webhooks when an appointment is booked and cancelled', async () => {
    const answer = await book('free', at(14, '09:00'), 'hooked@visitors.test')
    mockHook.mockClear()
    await linkPost('confirm', answer.id)
    expect(mockHook).toHaveBeenCalledWith(expect.anything(), SITE, 'booking.created', expect.objectContaining({ kind: 'appointment', appointmentId: answer.id, service: 'Chat', email: 'hooked@visitors.test' }))
    await (postRoute as Handler)(ev({ userId: editorId, body: { action: 'team-cancel', id: answer.id } }))
    expect(mockHook).toHaveBeenCalledWith(expect.anything(), SITE, 'booking.cancelled', expect.objectContaining({ appointmentId: answer.id }))
  })

  it('needs the plan only for new bookings, not to confirm or cancel', async () => {
    const answer = await book('free', at(13, '09:00'))
    mockPlanFeature.mockRejectedValue(Object.assign(new Error('Not on your plan'), { statusCode: 403 }))
    await expect(book('free', at(13, '10:00'))).rejects.toMatchObject({ statusCode: 403 })
    await expect((postRoute as Handler)(ev({ userId: editorId, body: { action: 'team-book', serviceName: 'X', date: addDays(today, 13), time: '12:00', duration: 30, name: 'X' } }))).rejects.toMatchObject({ statusCode: 403 })
    expect((await linkPost('confirm', answer.id)).status).toBe('confirmed')
    expect((await linkPost('cancel', answer.id)).status).toBe('cancelled')
  })

  it('lets staff confirm a pending appointment and add a phone booking by hand without double-booking', async () => {
    // Pending booking confirmed by staff on the customer's behalf.
    const pending = await book('free', at(9, '10:00'))
    expect(pending.status).toBe('pending')
    mockSend.mockClear()

    await expect((postRoute as Handler)(ev({ body: { action: 'team-confirm', id: pending.id } }))).rejects.toMatchObject({ statusCode: 401 })
    const confirmed = await (postRoute as Handler)(ev({ userId: editorId, body: { action: 'team-confirm', id: pending.id } })) as { status: string }
    expect(confirmed.status).toBe('confirmed')
    expect((await rowOf(pending.id)).status).toBe('confirmed')
    expect(subjects()).toContain('Booked: Chat')

    // Staff adds a phone booking manually (with no email).
    mockSend.mockClear()
    const manualDate = addDays(today, 10)
    const added = await (postRoute as Handler)(ev({
      userId: editorId,
      body: {
        action: 'team-book',
        serviceName: 'Phone Consultation',
        date: manualDate,
        time: '14:00',
        duration: 60,
        name: 'Pat Caller',
        phone: '07700 900123',
      },
    })) as { id: string; status: string }
    expect(added.status).toBe('confirmed')
    expect(await rowOf(added.id)).toMatchObject({ serviceName: 'Phone Consultation', name: 'Pat Caller', email: '', status: 'confirmed' })
    expect(mockSend).not.toHaveBeenCalled()

    // Overlapping manual booking is refused with 409.
    await expect((postRoute as Handler)(ev({
      userId: editorId,
      body: {
        action: 'team-book',
        serviceName: 'Overlap',
        date: manualDate,
        time: '14:30',
        duration: 30,
        name: 'Double Book',
      },
    }))).rejects.toMatchObject({ statusCode: 409 })

    // Public free times skip the manually booked hour.
    const freeSlots = await timesOn('free', 10)
    expect(freeSlots).not.toContain('14:00')
    expect(freeSlots).toContain('15:00')
  })
})

describe('where it happens, and the daily cap', () => {
  const every = [{ open: '09:00', close: '17:00' }]
  const hoursWith = (maxPerDay: number) => normalizeAppointmentSetting({
    useOpeningHours: false,
    hours: { mon: every, tue: every, wed: every, thu: every, fri: every, sat: every, sun: every },
    daysOff: [{ from: addDays(today, 20), to: addDays(today, 21) }],
    blockedTimes: [],
    maxPerDay,
  })
  const sentText = () => JSON.stringify(mockSend.mock.calls)
  // Days 16 and 17 are past the block's first page (14 days), so ask from that date.
  const timesFrom = async (days: number) => (await free('free', addDays(today, 16))).days.find(d => d.date === addDays(today, days))!.times.map(t => t.time)

  it('shows the place on the block, and sends the video link only once the time is theirs', async () => {
    const listed = await free('online') as Free & { service: { location: string } }
    expect(listed.service.location).toBe('Online video call')
    expect(JSON.stringify(listed)).not.toContain('meet.test')

    const answer = await book('online', at(15, '10:00'))
    expect(sentText()).toContain('Where: Online video call')
    expect(sentText()).not.toContain('meet.test/room-1')

    mockSend.mockClear()
    await linkPost('confirm', answer.id)
    expect(sentText()).toContain('Join online: https://meet.test/room-1')

    const ics = await (icsRoute as Handler)(ev({ params: { id: answer.id }, query: { token: await appointmentToken('ics', SITE, answer.id) } })) as string
    expect(ics).toContain('LOCATION:Online video call')
    expect(ics).toContain('meet.test/room-1')
  })

  it('keeps an online visitor’s own time zone, and puts their time in the emails', async () => {
    expect((await free('online')).service).toMatchObject({ visitorTime: true })
    const bookIn = (block: string, start: string, timeZone: string) =>
      (postRoute as Handler)(ev({ body: { action: 'book', path: 'massage', block, start, name: 'Vic', email: `tz${++seq}@visitors.test`, timeZone } })) as Promise<{ id: string }>

    mockSend.mockClear()
    const online = await bookIn('online', at(18, '14:00'), 'America/New_York')
    expect((await rowOf(online.id)).visitorTimeZone).toBe('America/New_York')
    expect(sentText()).toMatch(/your time\)/)

    // Not an online service, or nonsense: nothing kept.
    const inPerson = await bookIn('free', at(18, '09:00'), 'America/New_York')
    expect((await rowOf(inPerson.id)).visitorTimeZone).toBeNull()
    const junk = await bookIn('online', at(18, '16:00'), 'Mars/Olympus')
    expect((await rowOf(junk.id)).visitorTimeZone).toBeNull()
  })

  it('stops taking online bookings on a day that has its most, but lets the team add more', async () => {
    await saveSetting(ev(), 'appointments.settings', hoursWith(1))
    try {
      const first = await book('free', at(16, '09:00'))
      expect(first.status).toBe('pending')
      expect(await timesFrom(16)).toEqual([])
      expect((await timesFrom(17)).length).toBeGreaterThan(0)
      await expect(book('free', at(16, '14:00'))).rejects.toMatchObject({ statusCode: 409 })

      const added = await (postRoute as Handler)(ev({ userId: editorId, body: { action: 'team-book', serviceName: 'Extra', date: addDays(today, 16), time: '15:00', duration: 30, name: 'Pat' } })) as { status: string }
      expect(added.status).toBe('confirmed')

      // Cancelling frees the day again.
      await linkPost('cancel', first.id)
      await (postRoute as Handler)(ev({ userId: editorId, body: { action: 'team-cancel', id: (added as unknown as { id: string }).id } }))
      expect((await timesFrom(16)).length).toBeGreaterThan(0)
    }
    finally {
      await saveSetting(ev(), 'appointments.settings', hoursWith(0))
    }
  })
})

describe('the practitioner’s own calendar', () => {
  const busyAt = (days: number, from: string, to: string) => [
    'BEGIN:VCALENDAR',
    'BEGIN:VEVENT',
    'UID:busy',
    `DTSTART:${addDays(today, days).replace(/-/g, '')}T${from.replace(':', '')}00Z`,
    `DTEND:${addDays(today, days).replace(/-/g, '')}T${to.replace(':', '')}00Z`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n')
  const sync = (url: string) => (postRoute as Handler)(ev({ userId: editorId, body: { action: 'team-sync-calendar', url } })) as Promise<{ busyCalendarUrl: string | null; importedBusyCount: number }>

  it('blocks its busy times, and saving the appointment hours keeps the link', async () => {
    mockFetchIcal.mockResolvedValueOnce(busyAt(12, '13:00', '14:00'))
    expect(await sync('webcal://calendar.test/me.ics')).toMatchObject({ busyCalendarUrl: 'https://calendar.test/me.ics', importedBusyCount: 1 })
    expect(await timesOn('paid', 12)).not.toContain('13:00')

    // What Settings → Appointments sends: the hours only.
    const every = [{ open: '09:00', close: '17:00' }]
    await saveSetting(ev(), 'appointments.settings', normalizeAppointmentSetting({
      useOpeningHours: false,
      hours: { mon: every, tue: every, wed: every, thu: every, fri: every, sat: every, sun: every },
      daysOff: [{ from: addDays(today, 20), to: addDays(today, 21) }],
      blockedTimes: [],
    }))
    expect(await timesOn('paid', 12)).not.toContain('13:00')
    const list = await (getRoute as Handler)(ev({ userId: editorId, query: { team: 'upcoming' } })) as { busyCalendarUrl: string | null; importedBusyCount: number }
    expect(list).toMatchObject({ busyCalendarUrl: 'https://calendar.test/me.ics', importedBusyCount: 1 })
  })

  it('keeps the last busy times when the calendar can’t be read, and says why', async () => {
    mockFetchIcal.mockRejectedValueOnce(new Error('The calendar couldn’t be reached.'))
    await expect(sync('https://calendar.test/me.ics')).rejects.toMatchObject({ statusCode: 502 })
    expect(await timesOn('paid', 12)).not.toContain('13:00')
    const list = await (getRoute as Handler)(ev({ userId: editorId, query: { team: 'upcoming' } })) as { busyCalendarError: string | null }
    expect(list.busyCalendarError).toBe('The calendar couldn’t be reached.')
  })

  it('is read again every hour without anyone pressing Sync', async () => {
    // Synced within the last 50 minutes: not due yet.
    mockFetchIcal.mockResolvedValue(busyAt(13, '10:00', '11:00'))
    expect(await syncAppointmentBusyCalendars()).toEqual({ synced: 0, failed: 0 })

    await db().update(siteSettings).set({ updatedAt: '2000-01-01 00:00:00' })
      .where(and(eq(siteSettings.siteId, SITE), eq(siteSettings.key, 'appointments.busy_calendar')))
    expect(await syncAppointmentBusyCalendars()).toEqual({ synced: 1, failed: 0 })
    expect(mockFetchIcal).toHaveBeenLastCalledWith('https://calendar.test/me.ics', undefined, expect.stringContaining('private iCal address'))
    expect(await timesOn('paid', 13)).not.toContain('10:00')
    expect(await timesOn('paid', 12)).toContain('13:00')
    mockFetchIcal.mockReset()
  })

  it('unlinks, freeing the times again', async () => {
    expect(await sync('')).toMatchObject({ busyCalendarUrl: null, importedBusyCount: 0 })
    expect(await timesOn('paid', 13)).toContain('10:00')
  })
})

describe('intake answers and the staff feed', () => {
  it('holds a waiver on the appointment until it is confirmed, then saves it once', async () => {
    const formId = `form-${++seq}`
    await db().insert(forms).values({
      id: formId, siteId: SITE, name: 'Consent', slug: `consent-${seq}`, status: 'active',
      fields: [{ id: 'c1', type: 'text', label: 'Sign', name: 'sign', required: true }] as never,
    })
    const type = await seedContentType(db(), SITE, { slug: `consult-type-${seq}`, name: 'Consults' })
    await seedContentItem(db(), SITE, type, {
      slug: 'consult',
      title: 'Consult',
      settings: { intakeFormId: formId },
      content: { type: 'canvas', blocks: [{ id: 'c', type: 'canvas-appointment', props: { duration: 60, step: 60, noticeHours: 0, daysAhead: 30, serviceName: 'Consult' } }] },
    })
    const submissions = () => db().select().from(formSubmissions).where(eq(formSubmissions.formId, formId))

    const answer = await (postRoute as Handler)(ev({ body: { action: 'book', path: 'consult', block: 'c', start: at(25, '15:00'), name: 'Vic', email: 'vic-consent@visitors.test', intake: { sign: 'Vic' } } })) as { status: string; id: string }
    expect(answer.status).toBe('pending')
    expect((await rowOf(answer.id)).intake).toMatchObject({ formId })
    expect(await submissions()).toHaveLength(0)

    await linkPost('confirm', answer.id)
    await vi.waitFor(async () => expect(await submissions()).toHaveLength(1))
    expect((await submissions())[0]!.data).toMatchObject({ sign: 'Vic', 'Booked by': 'Vic <vic-consent@visitors.test>' })
    expect((await rowOf(answer.id)).intake).toBeNull()
  })

  it('makes a new staff feed link, and the old one stops working', async () => {
    const adminId = await seedUser(db(), { email: `admin-${++seq}@appt.test` })
    await seedRole(db(), adminId, SITE, 'admin')
    const feed = (url: string) => (staffFeedRoute as Handler)(ev({ query: { token: new URL(url).searchParams.get('token')! } }))
    const oldLink = await staffCalendarLink(ev(), SITE)
    await expect(feed(oldLink)).resolves.toContain('BEGIN:VCALENDAR')

    // Editors can't; admins can.
    await expect((postRoute as Handler)(ev({ userId: editorId, body: { action: 'team-new-feed-link' } }))).rejects.toMatchObject({ statusCode: 403 })
    const { calendarFeedUrl } = await (postRoute as Handler)(ev({ userId: adminId, body: { action: 'team-new-feed-link' } })) as { calendarFeedUrl: string }
    expect(calendarFeedUrl).not.toBe(oldLink)
    await expect(feed(calendarFeedUrl)).resolves.toContain('BEGIN:VCALENDAR')
    await expect(feed(oldLink)).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('request mode: the business approves each booking', () => {
  const asked = (block: string, start: string, address = `r${++seq}@visitors.test`) =>
    (postRoute as Handler)(ev({ body: { action: 'book', path: 'by-request', block, start, name: 'Rae', email: address } })) as Promise<{ status: string; id: string; url?: string }>
  const team = (body: Record<string, unknown>) => (postRoute as Handler)(ev({ userId: editorId, body }))
  const requestTimes = async (days: number) => (await (getRoute as Handler)(ev({ query: { path: 'by-request', block: 'free-req', from: addDays(today, 16) } })) as Free)
    .days.find(d => d.date === addDays(today, days))!.times.map(t => t.time)

  beforeAll(async () => {
    const type = (await db().query.contentTypes.findFirst())!
    const base = { duration: 60, step: 60, noticeHours: 0, daysAhead: 30, approval: true }
    await seedContentItem(db(), SITE, type.id, {
      slug: 'by-request',
      title: 'Shoots',
      content: {
        type: 'canvas',
        blocks: [
          { id: 'free-req', type: 'canvas-appointment', props: { ...base, serviceName: 'Portrait shoot' } },
          { id: 'paid-req', type: 'canvas-appointment', props: { ...base, serviceName: 'Wedding shoot', price: 200, currency: 'GBP', cancelHours: 48 } },
        ],
      },
    })
  })

  it('tells visitors bookings are requests, and keeps the time once they confirm their address', async () => {
    const listed = await (getRoute as Handler)(ev({ query: { path: 'by-request', block: 'free-req' } })) as Free & { service: { approval: boolean } }
    expect(listed.service.approval).toBe(true)

    const answer = await asked('free-req', at(26, '10:00'))
    expect(answer.status).toBe('pending')
    expect((await rowOf(answer.id)).needsApproval).toBe(true)

    mockSend.mockClear()
    expect((await linkPost('confirm', answer.id)).status).toBe('requested')
    expect((await rowOf(answer.id)).status).toBe('requested')
    expect(subjects()).toContain('Request received: Portrait shoot')
    expect(subjects()).not.toContain('Booked: Portrait shoot')
    // No booking.created until it's approved.
    expect(mockHook.mock.calls.filter(c => c[2] === 'booking.created' && (c[3] as { appointmentId: string }).appointmentId === answer.id)).toHaveLength(0)
    // The time stays kept even though no hold expiry applies.
    await db().update(appointments).set({ holdExpiresAt: new Date(Date.now() - 60_000).toISOString() }).where(eq(appointments.id, answer.id))
    expect(await requestTimes(26)).not.toContain('10:00')
    await expect(asked('free-req', at(26, '10:00'))).rejects.toMatchObject({ statusCode: 409 })

    // A second click on the link changes nothing.
    expect((await linkPost('confirm', answer.id)).status).toBe('requested')
  })

  it('lets the team approve a request: booked, emailed, and announced', async () => {
    const answer = await asked('free-req', at(26, '13:00'))
    await linkPost('confirm', answer.id)
    const list = await (getRoute as Handler)(ev({ userId: editorId, query: { team: 'upcoming' } })) as { appointments: Array<{ id: string; status: string }> }
    expect(list.appointments.find(a => a.id === answer.id)?.status).toBe('requested')

    mockSend.mockClear()
    mockHook.mockClear()
    expect(await team({ action: 'team-confirm', id: answer.id })).toEqual({ status: 'confirmed' })
    expect(await rowOf(answer.id)).toMatchObject({ status: 'confirmed' })
    expect(subjects()).toContain('Booked: Portrait shoot')
    expect(mockHook).toHaveBeenCalledWith(expect.anything(), SITE, 'booking.created', expect.objectContaining({ appointmentId: answer.id }))
  })

  it('lets the team decline a request, with a message, freeing the time', async () => {
    const answer = await asked('free-req', at(27, '10:00'))
    await linkPost('confirm', answer.id)
    mockSend.mockClear()
    expect(await team({ action: 'team-decline', id: answer.id, message: 'I am away that week.' })).toEqual({ refunded: false })
    expect((await rowOf(answer.id)).status).toBe('cancelled')
    expect(subjects()).toContain('Not available: Portrait shoot')
    expect(JSON.stringify(mockSend.mock.calls)).toContain('I am away that week.')
    expect(await requestTimes(27)).toContain('10:00')
    // Only requests can be declined, and only editors may.
    const booked = await asked('free-req', at(27, '12:00'))
    await linkPost('confirm', booked.id)
    await team({ action: 'team-confirm', id: booked.id })
    await expect(team({ action: 'team-decline', id: booked.id })).rejects.toMatchObject({ statusCode: 409 })
    await expect((postRoute as Handler)(ev({ body: { action: 'team-decline', id: booked.id } }))).rejects.toMatchObject({ statusCode: 401 })
  })

  it('takes the payment up front for a paid request, and refunds it in full when declined', async () => {
    const answer = await asked('paid-req', at(28, '10:00'))
    expect(answer.status).toBe('checkout')
    const args = stripe.createPaymentCheckout.mock.calls[0]![0] as { metadata: Record<string, string>; successUrl: string }
    expect(args.successUrl).toContain('type=appointment-request')
    const held = await rowOf(answer.id)
    await handleOneOffCheckoutCompleted(ev(), {
      id: held.stripeSessionId!, mode: 'payment', payment_status: 'paid', payment_intent: 'pi_req_1', amount_total: 20000, currency: 'gbp', metadata: args.metadata,
    })
    expect(await rowOf(answer.id)).toMatchObject({ status: 'requested', paymentStatus: 'paid' })
    expect(subjects()).toContain('Request received: Wedding shoot')

    expect(await team({ action: 'team-decline', id: answer.id })).toEqual({ refunded: true })
    expect(stripe.refundPayment).toHaveBeenCalled()
    expect(await rowOf(answer.id)).toMatchObject({ status: 'cancelled', paymentStatus: 'refunded' })
  })

  it('refunds in full when the visitor withdraws a paid request, whatever the refund rule', async () => {
    const answer = await asked('paid-req', at(28, '14:00'))
    const args = stripe.createPaymentCheckout.mock.calls[0]![0] as { metadata: Record<string, string> }
    await handleOneOffCheckoutCompleted(ev(), {
      id: (await rowOf(answer.id)).stripeSessionId!, mode: 'payment', payment_status: 'paid', payment_intent: 'pi_req_2', amount_total: 20000, currency: 'gbp', metadata: args.metadata,
    })
    // Inside the 48-hour no-refund window, but it was never accepted.
    await db().update(appointments).set({ startsAt: new Date(Date.now() + 3_600_000).toISOString() }).where(eq(appointments.id, answer.id))
    mockSend.mockClear()
    expect(await linkPost('cancel', answer.id)).toMatchObject({ status: 'cancelled', refund: true })
    expect(subjects()).toContain('Request withdrawn: Wedding shoot')
  })

  it('cancels and refunds a request nobody answered before it started', async () => {
    const answer = await asked('paid-req', at(29, '10:00'))
    const args = stripe.createPaymentCheckout.mock.calls[0]![0] as { metadata: Record<string, string> }
    await handleOneOffCheckoutCompleted(ev(), {
      id: (await rowOf(answer.id)).stripeSessionId!, mode: 'payment', payment_status: 'paid', payment_intent: 'pi_req_3', amount_total: 20000, currency: 'gbp', metadata: args.metadata,
    })
    const past = new Date(Date.now() - 3_600_000)
    await db().update(appointments).set({ startsAt: past.toISOString(), endsAt: new Date(past.getTime() + 3_600_000).toISOString() }).where(eq(appointments.id, answer.id))
    mockSend.mockClear()
    stripe.refundPayment.mockClear()
    expect(await sendAppointmentReminders()).toMatchObject({ expired: 1 })
    expect(await rowOf(answer.id)).toMatchObject({ status: 'cancelled', paymentStatus: 'refunded' })
    expect(stripe.refundPayment).toHaveBeenCalledTimes(1)
    expect(subjects()).toContain('Not confirmed: Wedding shoot')
    // Runs once.
    expect(await sendAppointmentReminders()).toMatchObject({ expired: 0 })
  })
})

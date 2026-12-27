import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { isForeignOriginRequest } from '../../utils/csrf'
import { ulid } from 'ulid'
import { requireRole } from '../../utils/permissions'
import { requireSiteId } from '../../utils/site-context'
import { requirePlanFeature } from '../../utils/hosting-plans'
import { rateLimit } from '../../utils/rate-limit'
import { passesSiteTurnstile } from '../../utils/turnstile'
import { getClientIp } from '../../utils/client-ip'
import { bookAppointment } from '../../utils/appointments/booking'
import { bookAppointmentByTeam, cancelAppointmentByTeam, confirmAppointmentByTeam, declineAppointmentByTeam, eraseAppointmentByTeam } from '../../utils/appointments/team'
import { cancelAppointmentByLink, confirmAppointment, stopFollowUpsByLink } from '../../utils/appointments/links'
import { resolveService } from '../../utils/appointments/service'
import { rotateStaffCalendarLink } from '../../utils/appointments/shared'
import { syncBusyCalendarFromAdmin } from '../../utils/appointment-busy-calendar'
import { getIntakeForm, holdIntake, intakeFields } from '../../utils/booking-intake'
import { checkFormAnswers } from '../../utils/form-submission'
import { isDemoMode } from '../../utils/demo-mode'
import { useDb } from '../../utils/db'
import { forbidden, notFound, validationError } from '../../utils/response'
import { formatEventWhen } from '@nuxflow/canvas/events'
import { writeAuditLog } from '../../utils/audit'

const link = { id: z.string().max(40), token: z.string().max(128) }
const bodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('book'),
    path: z.string().max(500),
    block: z.string().min(1).max(100),
    start: z.string().max(40),
    name: z.string().trim().min(1, 'Please enter your name').max(100),
    email: z.string().trim().max(254).email(),
    phone: z.string().trim().max(40).optional(),
    note: z.string().trim().max(1000).optional(),
    turnstileToken: z.string().max(4096).optional(),
    // Honeypot: bots that fill every input get a normal-looking answer and nothing is stored.
    website: z.string().max(500).optional(),
    // Answers to the page's intake form, when it has one (server/utils/booking-intake.ts).
    intake: z.record(z.string(), z.unknown()).optional(),
    // The visitor's browser time zone, kept for an online service's emails (`visitorTime`).
    timeZone: z.string().max(64).optional(),
    // "Don't send me a thank-you email afterwards".
    noFollowUp: z.boolean().optional(),
  }),
  z.object({ action: z.literal('confirm'), ...link }),
  z.object({ action: z.literal('cancel'), ...link }),
  z.object({ action: z.literal('stop-follow-up'), ...link }),
  z.object({ action: z.literal('team-cancel'), id: z.string().max(40) }),
  z.object({ action: z.literal('team-erase'), id: z.string().max(40) }),
  // Also approves a request (a service with "Approve each booking yourself").
  z.object({ action: z.literal('team-confirm'), id: z.string().max(40) }),
  z.object({ action: z.literal('team-decline'), id: z.string().max(40), message: z.string().trim().max(1000).optional() }),
  z.object({
    action: z.literal('team-book'),
    serviceName: z.string().trim().min(1, 'Please enter a service name').max(120),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Please choose a date'),
    time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Please choose a start time'),
    duration: z.coerce.number().int().min(5).max(480),
    buffer: z.coerce.number().int().min(0).max(240).optional(),
    name: z.string().trim().min(1, 'Please enter the customer\'s name').max(100),
    email: z.union([z.literal(''), z.string().trim().max(254).email()]).optional(),
    phone: z.string().trim().max(40).optional(),
    note: z.string().trim().max(1000).optional(),
    sendEmail: z.boolean().optional(),
    noFollowUp: z.boolean().optional(),
  }),
  z.object({
    action: z.literal('team-sync-calendar'),
    url: z.string().max(2000).optional(),
  }),
  z.object({ action: z.literal('team-new-feed-link') }),
])

const oneClickSchema = z.object({ do: z.literal('stop-follow-up').optional().catch(undefined), id: link.id.optional(), token: link.token.optional() })

// One-to-one appointments (server/utils/appointments.ts). Not under /api — see
// appointments.get.ts — so the CSRF middleware (which covers /api/**) doesn't see it:
// requests from another site are refused here instead.
export default defineEventHandler(async (event) => {
  const siteId = requireSiteId(event)
  if (isForeignOriginRequest(event)) throw forbidden('Appointments can only be booked from this site')
  // A mail app's own Unsubscribe button (RFC 8058): a form post with everything in the address.
  const oneClick = parseQuery(event, oneClickSchema)
  if (oneClick.do) {
    await rateLimit(event, { limit: 20, windowMs: 60_000, keyPrefix: 'appointments-stop-follow-up' })
    const stopped = await stopFollowUpsByLink(event, oneClick.id ?? '', oneClick.token ?? '')
    if (!stopped) throw notFound('This link isn\'t valid.')
    return { stopped: true }
  }
  const body = await parseBody(event, bodySchema)
  // Only new bookings need the plan. Confirming, cancelling (with its refund) and erasing
  // must keep working on a site whose plan no longer includes appointments.
  if (body.action === 'book' || body.action === 'team-book' || body.action === 'team-sync-calendar') {
    await requirePlanFeature(event, 'appointments')
  }

  if (body.action === 'team-sync-calendar') {
    const { userId } = await requireRole(event, 'editor')
    const result = await syncBusyCalendarFromAdmin(event, body.url ?? '')
    await writeAuditLog(event, userId, { action: 'update', resource: 'appointments', after: { busyCalendarUrl: result.busyCalendarUrl, importedBusyCount: result.importedBusyCount } })
    return result
  }

  if (body.action === 'team-new-feed-link') {
    const { userId } = await requireRole(event, 'admin')
    const calendarFeedUrl = await rotateStaffCalendarLink(event, siteId)
    await writeAuditLog(event, userId, { action: 'update', resource: 'appointments', after: { staffFeedLink: 'replaced' } })
    return { calendarFeedUrl }
  }

  if (body.action === 'team-cancel') {
    const { userId } = await requireRole(event, 'editor')
    const result = await cancelAppointmentByTeam(event, body.id)
    await writeAuditLog(event, userId, { action: 'update', resource: 'appointments', resourceId: body.id, after: { status: 'cancelled', refunded: result.refunded } })
    return result
  }

  if (body.action === 'team-erase') {
    const { userId } = await requireRole(event, 'admin')
    await eraseAppointmentByTeam(event, body.id)
    await writeAuditLog(event, userId, { action: 'delete', resource: 'appointments', resourceId: body.id })
    return { erased: true }
  }

  if (body.action === 'team-confirm') {
    const { userId } = await requireRole(event, 'editor')
    const result = await confirmAppointmentByTeam(event, body.id)
    await writeAuditLog(event, userId, { action: 'update', resource: 'appointments', resourceId: body.id, after: { status: result.status } })
    return result
  }

  if (body.action === 'team-decline') {
    const { userId } = await requireRole(event, 'editor')
    const result = await declineAppointmentByTeam(event, body.id, body.message ?? '')
    await writeAuditLog(event, userId, { action: 'update', resource: 'appointments', resourceId: body.id, after: { status: 'cancelled', declined: true, refunded: result.refunded } })
    return result
  }

  if (body.action === 'team-book') {
    const { userId } = await requireRole(event, 'editor')
    const result = await bookAppointmentByTeam(event, body)
    await writeAuditLog(event, userId, { action: 'create', resource: 'appointments', resourceId: result.id, after: { serviceName: body.serviceName, date: body.date, time: body.time, name: body.name } })
    return result
  }

  await rateLimit(event, { limit: body.action === 'book' ? 5 : 20, windowMs: 60_000, keyPrefix: `appointments-${body.action}` })
  // Each booking holds a time for a while: an hourly cap stops one visitor filling the diary.
  if (body.action === 'book') await rateLimit(event, { limit: 10, windowMs: 3_600_000, keyPrefix: 'appointments-book-hour' })

  if (body.action === 'confirm' || body.action === 'cancel' || body.action === 'stop-follow-up') {
    const act = { 'confirm': confirmAppointment, 'cancel': cancelAppointmentByLink, 'stop-follow-up': stopFollowUpsByLink }[body.action]
    const result = await act(event, body.id, body.token)
    if (!result) throw notFound('This link isn\'t valid.')
    return result
  }

  if (body.website) return { status: 'pending', id: ulid() }
  // Bookings send email and can take money: not something the shared demo login should do.
  if (isDemoMode(event)) throw forbidden('Booking appointments is switched off in the demo.')
  const ip = getClientIp(event) ?? undefined
  if (!(await passesSiteTurnstile(event, body.turnstileToken))) validationError('Spam check failed')

  const ctx = await resolveService(event, body.path, body.block)
  // A waiver or questionnaire must be answered before the booking goes through.
  const form = await getIntakeForm(useDb(event), siteId, ctx.page.sourceItemId ?? ctx.page.id)
  const answers = form ? checkFormAnswers(intakeFields(form), body.intake ?? {}) : null

  // Saved as a submission of the form once the appointment is confirmed (booking-intake.ts).
  let intake = null
  if (form && answers) {
    const userId = (await getAuthSession(event).catch(() => null))?.user.id ?? null
    intake = holdIntake(form, { ...answers, 'Appointment': `${ctx.service.name} · ${formatEventWhen({ eventStartAt: body.start, eventAllDay: false }, ctx.timeZone, ctx.locale)}`, 'Booked by': `${body.name} <${body.email}>` }, ip, userId)
  }

  return bookAppointment(event, ctx, { ...body, intake })
})

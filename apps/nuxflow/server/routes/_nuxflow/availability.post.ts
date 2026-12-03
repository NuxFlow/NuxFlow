import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { isForeignOriginRequest } from '../../utils/csrf'
import { requireRole } from '../../utils/permissions'
import { requireSiteId } from '../../utils/site-context'
import { rateLimit } from '../../utils/rate-limit'
import { addFeed, addOwnBlock, removeFeed, removeOwnBlock, syncItemFeeds } from '../../utils/availability'
import { sendStayEnquiry } from '../../utils/stay-enquiry'
import { verifyTurnstile } from '../../utils/turnstile'
import { getClientIp } from '../../utils/client-ip'
import { STAY_LIMITS } from '@nuxflow/canvas/stays'
import { isDemoMode } from '../../utils/demo-mode'
import { forbidden, validationError } from '../../utils/response'
import { writeAuditLog } from '../../utils/audit'

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const item = z.string().min(1).max(40)
const bodySchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add-feed'), item, url: z.string().min(1).max(2000), label: z.string().max(60).default('') }),
  z.object({ action: z.literal('remove-feed'), item, id: z.string().max(40) }),
  z.object({ action: z.literal('add-block'), item, start: date, end: date, note: z.string().max(200).optional() }),
  z.object({ action: z.literal('remove-block'), item, id: z.string().max(40) }),
  z.object({ action: z.literal('sync'), item }),
  // A visitor's enquiry from the Availability calendar block (stay-enquiry.ts).
  z.object({
    action: z.literal('enquire'),
    path: z.string().max(500),
    block: z.string().min(1).max(100),
    arrive: date,
    leave: date,
    guests: z.coerce.number().int().min(1).max(STAY_LIMITS.maxGuests),
    name: z.string().trim().min(1, 'Please enter your name').max(100),
    email: z.string().trim().max(254).email('Please enter a valid email address'),
    phone: z.string().trim().max(40).optional(),
    message: z.string().trim().max(STAY_LIMITS.message).optional(),
    turnstileToken: z.string().max(4096).optional(),
    // Honeypot: bots that fill every input get a normal-looking answer and nothing is stored.
    website: z.string().max(500).optional(),
  }),
])

// The editor's Availability panel (server/utils/availability.ts), and visitors' enquiries
// from the Availability calendar block (stay-enquiry.ts). Not under /api — see
// availability.get.ts — so the CSRF middleware (which covers /api/**) doesn't see it:
// requests from another site are refused here instead.
export default defineEventHandler(async (event) => {
  const siteId = requireSiteId(event)
  if (isForeignOriginRequest(event)) throw forbidden('Availability can only be changed from this site')

  const body = await parseBody(event, bodySchema)

  if (body.action === 'enquire') {
    await rateLimit(event, { limit: 5, windowMs: 60_000, keyPrefix: 'stay-enquiry' })
    await rateLimit(event, { limit: 20, windowMs: 3_600_000, keyPrefix: 'stay-enquiry-hour' })
    if (body.website) return { sent: true }
    if (isDemoMode(event)) throw forbidden('Enquiries are switched off in the demo.')
    if (!(await verifyTurnstile(body.turnstileToken ?? '', getClientIp(event) ?? undefined))) throw validationError('Spam check failed. Please try again.')
    return sendStayEnquiry(event, siteId, {
      path: body.path, block: body.block, arrive: body.arrive, leave: body.leave, guests: body.guests,
      name: body.name, email: body.email, phone: body.phone || undefined, message: body.message || undefined,
    })
  }

  const { userId } = await requireRole(event, 'editor')

  // Following a calendar makes the Worker fetch an address someone typed in.
  const fetches = body.action === 'add-feed' || body.action === 'sync'
  if (fetches && isDemoMode(event)) throw forbidden('Following calendars is switched off in the demo.')
  if (fetches) await rateLimit(event, { limit: 20, windowMs: 60_000, keyPrefix: 'availability-sync' })

  switch (body.action) {
    case 'add-feed': {
      const feed = await addFeed(event, siteId, body.item, body.url, body.label)
      await writeAuditLog(event, userId, { action: 'create', resource: 'availability_feeds', resourceId: feed.id })
      return { feed }
    }
    case 'remove-feed':
      await removeFeed(event, siteId, body.item, body.id)
      await writeAuditLog(event, userId, { action: 'delete', resource: 'availability_feeds', resourceId: body.id })
      return { success: true }
    case 'add-block': {
      const result = await addOwnBlock(event, siteId, body.item, body)
      await writeAuditLog(event, userId, { action: 'create', resource: 'availability_blocks', resourceId: result.id })
      return result
    }
    case 'remove-block':
      await removeOwnBlock(event, siteId, body.item, body.id)
      await writeAuditLog(event, userId, { action: 'delete', resource: 'availability_blocks', resourceId: body.id })
      return { success: true }
    case 'sync':
      return { feeds: await syncItemFeeds(event, siteId, body.item) }
  }
})

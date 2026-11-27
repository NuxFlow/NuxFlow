import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { requireSiteUser } from '../../../utils/permissions'
import { useDb } from '../../../utils/db'
import { pushSubscriptions, visitorPushSubscriptions } from '@nuxflow/db/schema'
import { and, asc, count, eq, notInArray } from 'drizzle-orm'
import { ulid } from 'ulid'
import { created, validationError } from '../../../utils/response'
import { rateLimit } from '../../../utils/rate-limit'
import { isKnownPushService } from '../../../utils/webpush'
import { requireSiteId } from '../../../utils/site-context'

const MAX_SUBSCRIPTIONS_PER_USER = 10
const MAX_VISITOR_SUBSCRIPTIONS_PER_SITE = 5_000

const bodySchema = z.object({
  endpoint: z.string().url().max(2048),
  p256dh: z.string().min(1).max(200),
  auth: z.string().min(1).max(100),
})

export default defineEventHandler(async (event) => {
  await rateLimit(event, { limit: 20, windowMs: 60 * 60_000, keyPrefix: 'push-subscribe' })
  const siteId = requireSiteId(event)
  const body = await parseBody(event, bodySchema)
  const db = useDb(event)

  if (!isKnownPushService(body.endpoint)) {
    validationError('Invalid push subscription endpoint')
  }

  // Signed-in site users subscribe in `push_subscriptions` (so user-targeted alerts reach them);
  // anonymous visitors subscribe in `visitor_push_subscriptions` (for site-wide broadcasts).
  const userId = await requireSiteUser(event).then(r => r.userId).catch(() => null)

  if (userId) {
    const existing = await db.query.pushSubscriptions.findFirst({
      where: and(
        eq(pushSubscriptions.userId, userId),
        eq(pushSubscriptions.siteId, siteId),
        eq(pushSubscriptions.endpoint, body.endpoint),
      ),
      columns: { id: true },
    })

    if (existing) {
      await db.update(pushSubscriptions)
        .set({ p256dh: body.p256dh, auth: body.auth })
        .where(and(eq(pushSubscriptions.id, existing.id), eq(pushSubscriptions.siteId, siteId)))
    }
    else {
      await db.insert(pushSubscriptions).values({
        id: ulid(),
        siteId,
        userId,
        endpoint: body.endpoint,
        p256dh: body.p256dh,
        auth: body.auth,
      })

      const keep = await db.select({ id: pushSubscriptions.id }).from(pushSubscriptions)
        .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.siteId, siteId)))
        .orderBy(asc(pushSubscriptions.createdAt), asc(pushSubscriptions.id))
      if (keep.length > MAX_SUBSCRIPTIONS_PER_USER) {
        await db.delete(pushSubscriptions).where(and(
          eq(pushSubscriptions.userId, userId),
          eq(pushSubscriptions.siteId, siteId),
          notInArray(pushSubscriptions.id, keep.slice(-MAX_SUBSCRIPTIONS_PER_USER).map(r => r.id)),
        ))
      }
    }
    // Remove any prior anonymous row for the same browser so broadcasts don't double-deliver.
    await db.delete(visitorPushSubscriptions).where(and(
      eq(visitorPushSubscriptions.siteId, siteId),
      eq(visitorPushSubscriptions.endpoint, body.endpoint),
    ))
  }
  else {
    const existing = await db.query.visitorPushSubscriptions.findFirst({
      where: and(
        eq(visitorPushSubscriptions.siteId, siteId),
        eq(visitorPushSubscriptions.endpoint, body.endpoint),
      ),
      columns: { id: true },
    })

    if (existing) {
      await db.update(visitorPushSubscriptions)
        .set({ p256dh: body.p256dh, auth: body.auth })
        .where(and(eq(visitorPushSubscriptions.id, existing.id), eq(visitorPushSubscriptions.siteId, siteId)))
    }
    else {
      const [totalRow] = await db.select({ n: count() }).from(visitorPushSubscriptions)
        .where(eq(visitorPushSubscriptions.siteId, siteId))
      if ((totalRow?.n ?? 0) >= MAX_VISITOR_SUBSCRIPTIONS_PER_SITE) {
        throw httpError({ status: 429, message: 'This site has reached its visitor notification limit.' })
      }
      await db.insert(visitorPushSubscriptions).values({
        id: ulid(),
        siteId,
        endpoint: body.endpoint,
        p256dh: body.p256dh,
        auth: body.auth,
      })
    }
  }

  return created(event, { subscribed: true })
})

import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { eq } from 'drizzle-orm'
import { hostingSubscriptions, users } from '@nuxflow/db/schema'
import { useDb } from '../../../../utils/db'
import { requireSuperAdmin } from '../../../../utils/permissions'
import { requireControlPlane } from '../../../../utils/control-plane'
import { parseBody } from '../../../../utils/validate'
import { findSite } from '../../../../utils/pool-sites'
import { sendSetPasswordEmailForPool } from '../../../../utils/pool-sign-in'
import { POOL_PROTOCOL } from '../../../../utils/pool-admin'
import { sendTemplatedEmail } from '../../../../utils/email-template'
import { eventForSite, getPrimarySite } from '../../../../utils/site-info'
import { badRequest, notFound } from '../../../../utils/response'

const bodySchema = z.object({
  siteId: z.string().min(1).max(64).optional(),
  subscriptionId: z.string().min(1).max(64).optional(),
}).refine(v => Boolean(v.siteId || v.subscriptionId), { message: 'Provide siteId or subscriptionId' })

/** Re-sends the welcome / sign-in email for a hosted site owner. */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  await requireSuperAdmin(event)
  const body = await parseBody(event, bodySchema)
  const db = useDb(event)

  let siteId = body.siteId ?? null
  let ownerUserId: string | null = null

  if (body.subscriptionId) {
    const [sub] = await db.select({ hostedSiteId: hostingSubscriptions.hostedSiteId, ownerUserId: hostingSubscriptions.ownerUserId })
      .from(hostingSubscriptions)
      .where(eq(hostingSubscriptions.id, body.subscriptionId))
      .limit(1)
    if (!sub) throw notFound('Subscription not found')
    siteId = siteId ?? sub.hostedSiteId
    ownerUserId = sub.ownerUserId
  } else if (siteId) {
    const [sub] = await db.select({ ownerUserId: hostingSubscriptions.ownerUserId })
      .from(hostingSubscriptions)
      .where(eq(hostingSubscriptions.hostedSiteId, siteId))
      .limit(1)
    ownerUserId = sub?.ownerUserId ?? null
  }

  if (!siteId || !ownerUserId) throw badRequest('Hosted site or owner not found')

  const primary = await getPrimarySite(event)
  if (!primary) throw notFound('Primary site not found')
  const primaryEvent = eventForSite(event, primary.id)
  const site = await findSite(primaryEvent, siteId)
  if (!site) throw notFound('Site not found')

  const [owner] = await db.select({ id: users.id, name: users.name, email: users.email, emailVerified: users.emailVerified })
    .from(users)
    .where(eq(users.id, ownerUserId))
    .limit(1)
  if (!owner) throw notFound('Owner account not found')

  if (site.poolId && !owner.emailVerified) {
    const res = await sendSetPasswordEmailForPool(primaryEvent, {
      protocol: POOL_PROTOCOL,
      poolId: site.poolId,
      siteId: site.id,
      email: owner.email,
      purpose: 'invite',
    })
    return { ok: res.emailDelivery.sent, reason: res.emailDelivery.sent ? undefined : res.emailDelivery.reason }
  }

  await sendTemplatedEmail(primaryEvent, {
    to: owner.email,
    subject: `Your site ${site.name} is ready`,
    category: 'invite',
    template: {
      heading: 'Welcome to your NuxFlow site',
      paragraphs: [
        `Hi ${owner.name},`,
        `Your site ${site.name} is live at ${site.domain}. Sign in below to open your admin dashboard.`,
      ],
      action: { label: 'Open site admin', url: `https://${site.domain}/_nuxflow/auth/start?${new URLSearchParams({ return_to: '/admin' })}` },
    },
  })

  return { ok: true }
})

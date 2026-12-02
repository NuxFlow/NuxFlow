import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { and, eq, ne } from 'drizzle-orm'
import { hostingSubscriptions } from '@nuxflow/db/schema'
import { useDb } from '../../../../../utils/db'
import { requireControlPlane } from '../../../../../utils/control-plane'
import { parseBody } from '../../../../../utils/validate'
import { transferSiteOwnership } from '../../../../../utils/site-transfer'
import { findSite } from '../../../../../utils/pool-sites'
import { eventForSite, getPrimarySite } from '../../../../../utils/site-info'
import { badRequest, forbidden, notFound } from '../../../../../utils/response'

const bodySchema = z.object({
  newOwnerEmail: z.string().trim().email().max(254),
  removePreviousOwner: z.boolean().optional().default(false),
})

/** Customer self-service endpoint to transfer ownership of their own hosted site to another user. */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  const session = await requireSession(event)
  const siteId = getRouterParam(event, 'id')
  if (!siteId) throw badRequest('Missing site id')
  const body = await parseBody(event, bodySchema)

  const db = useDb(event)
  const [sub] = await db.select({
    id: hostingSubscriptions.id,
    ownerUserId: hostingSubscriptions.ownerUserId,
    status: hostingSubscriptions.status,
    pausedForNonPayment: hostingSubscriptions.pausedForNonPayment,
  })
    .from(hostingSubscriptions)
    .where(and(eq(hostingSubscriptions.hostedSiteId, siteId), ne(hostingSubscriptions.status, 'deleted')))
    .limit(1)

  if (!sub || sub.ownerUserId !== session.user.id) {
    throw notFound('Hosted site not found')
  }
  if (sub.pausedForNonPayment) {
    throw forbidden('Cannot transfer ownership while billing is paused for non-payment.')
  }

  const primary = await getPrimarySite(event)
  if (primary) {
    const site = await findSite(eventForSite(event, primary.id), siteId)
    if (site?.status === 'suspended') {
      throw forbidden('Cannot transfer ownership of a suspended site.')
    }
  }

  return transferSiteOwnership(event, {
    siteId,
    newOwnerEmail: body.newOwnerEmail,
    actorUserId: session.user.id,
    removePreviousOwner: body.removePreviousOwner,
  })
})

import { defineEventHandler, getQuery, getRouterParam } from 'h3'
import { z } from 'zod'
import { and, eq } from 'drizzle-orm'
import { hostingSubscriptions } from '@nuxflow/db/schema'
import { requireAccountSession } from '../../../../utils/auth'
import { requireControlPlane } from '../../../../utils/control-plane'
import { errorMessage } from '../../../../utils/errors'
import { hostingContext } from '../../../../utils/hosting-billing'
import { findSite } from '../../../../utils/pool-sites'
import { deleteSiteFromControlPlane } from '../../../../utils/site-deletion-control-plane'
import { httpError, noContent, notFound, validationError } from '../../../../utils/response'
import { parseBody } from '../../../../utils/validate'

const bodySchema = z.object({
  confirmDomain: z.string().trim().min(1),
})

/**
 * Self-service hosted site deletion for the subscription owner on the accounts origin.
 * Cancels any Stripe subscription, deletes the site (control plane or pool), and unblocks
 * solo owners from GDPR account deletion.
 */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  const ctx = await hostingContext(event)
  const session = await requireAccountSession(event)
  const subscriptionId = getRouterParam(event, 'id')!
  const q = getQuery(event).confirmDomain
  const confirmDomain = typeof q === 'string' && q.trim()
    ? q.trim()
    : (await parseBody(event, bodySchema)).confirmDomain

  const sub = await ctx.db.query.hostingSubscriptions.findFirst({
    where: and(eq(hostingSubscriptions.id, subscriptionId), eq(hostingSubscriptions.ownerUserId, session.user.id)),
  })
  if (!sub || !sub.hostedSiteId) throw notFound('Hosted site not found.')

  const site = await findSite(ctx.primaryEvent, sub.hostedSiteId)
  if (!site) throw notFound('Site not found.')
  if (confirmDomain.toLowerCase() !== site.domain.toLowerCase()) {
    throw validationError(`Type ${site.domain} to confirm deletion.`)
  }

  try {
    await deleteSiteFromControlPlane(ctx.primaryEvent, site.id, session.user.id)
  } catch (err: unknown) {
    if ((err as { statusCode?: number } | null)?.statusCode) throw err
    console.error('[hosting/delete-site]', errorMessage(err, String(err)))
    throw httpError({ status: 500, message: errorMessage(err, 'Could not delete site') })
  }
  return noContent(event)
})

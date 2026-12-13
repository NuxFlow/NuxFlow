import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { requireSuperAdmin } from '../../../../../utils/permissions'
import { requireControlPlane } from '../../../../../utils/control-plane'
import { parseBody } from '../../../../../utils/validate'
import { transferSiteOwnership } from '../../../../../utils/site-transfer'
import { badRequest } from '../../../../../utils/response'

const bodySchema = z.object({
  newOwnerEmail: z.string().trim().email().max(254),
  removePreviousOwner: z.boolean().optional().default(false),
})

/** Super-admin endpoint to transfer ownership of any site to another existing user. */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  const { userId } = await requireSuperAdmin(event)
  const siteId = getRouterParam(event, 'id')
  if (!siteId) throw badRequest('Missing site id')
  const body = await parseBody(event, bodySchema)
  return transferSiteOwnership(event, {
    siteId,
    newOwnerEmail: body.newOwnerEmail,
    actorUserId: userId,
    removePreviousOwner: body.removePreviousOwner,
    // The operator can already look accounts up; tell them exactly what's wrong.
    explainRefusal: true,
  })
})

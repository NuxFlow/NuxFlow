import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { requireSiteId } from '../../../../utils/site-context'
import { requirePlanFeature } from '../../../../utils/hosting-plans'
import { updateSiteForm } from '../../../../utils/form-save'
import { formFieldsSchema, formNotificationsSchema, formRedirectSchema, formSlugSchema } from '../../../../utils/form-defs'

const bodySchema = z.object({
  name: z.string().min(1).max(200).optional(),
  slug: formSlugSchema.optional(),
  fields: formFieldsSchema.optional(),
  status: z.enum(['active', 'draft', 'closed']).optional(),
  redirectUrl: formRedirectSchema,
  successMessage: z.string().max(2000).nullish(),
  notifications: formNotificationsSchema.optional(),
})

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  await requirePlanFeature(event, 'forms')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const formIdentifier = getRouterParam(event, 'formIdentifier')!
  const body = await parseBody(event, bodySchema)

  return updateSiteForm(event, db, siteId, userId, formIdentifier, body)
})

import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { created } from '../../../utils/response'
import { requireSiteId } from '../../../utils/site-context'
import { requirePlanFeature } from '../../../utils/hosting-plans'
import { createSiteForm } from '../../../utils/form-save'
import { formFieldsSchema, formNotificationsSchema, formRedirectSchema, formSlugSchema } from '../../../utils/form-defs'

const bodySchema = z.object({
  name: z.string().min(1).max(200),
  slug: formSlugSchema,
  fields: formFieldsSchema.default([]),
  // Live by default: a form is made to be filled in, and the builder has a Status control.
  status: z.enum(['active', 'draft', 'closed']).default('active'),
  redirectUrl: formRedirectSchema,
  successMessage: z.string().max(2000).nullish(),
  notifications: formNotificationsSchema.optional(),
})

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  await requirePlanFeature(event, 'forms')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const body = await parseBody(event, bodySchema)
  const { id } = await createSiteForm(event, db, siteId, userId, body)
  return created(event, { id })
})

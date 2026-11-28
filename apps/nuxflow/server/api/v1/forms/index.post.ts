import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../utils/audit'
import { created } from '../../../utils/response'
import { forms } from '@nuxflow/db/schema'
import { ulid } from 'ulid'
import { requireSiteId } from '../../../utils/site-context'
import { requirePlanFeature } from '../../../utils/hosting-plans'
import { assertFormSlugAvailable, formFieldsSchema, formNotificationsSchema, formRedirectSchema, formSlugSchema } from '../../../utils/form-defs'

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
  await assertFormSlugAvailable(db, siteId, body.slug)

  const id = ulid()
  const formInsert = db.insert(forms).values({
    id,
    siteId,
    ...body,
    successMessage: body.successMessage?.trim() || null,
  })

  const auditInsert = buildAuditLogInsert(event, userId, { action: 'create', resource: 'form', resourceId: id, after: body })
  await batchWithAudit(db, [formInsert], auditInsert)

  return created(event, { id })
})

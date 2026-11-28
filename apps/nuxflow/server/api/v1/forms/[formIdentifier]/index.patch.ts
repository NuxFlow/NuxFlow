import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../../utils/audit'
import { forms } from '@nuxflow/db/schema'
import { and, eq, sql } from 'drizzle-orm'
import { getFormByIdOrThrow } from '../../../../utils/resource-queries'
import { purgeEdgeCache } from '../../../../utils/edge-cache'
import { requireSiteId } from '../../../../utils/site-context'
import { requirePlanFeature } from '../../../../utils/hosting-plans'
import { assertFormSlugAvailable, formFieldsSchema, formNotificationsSchema, formRedirectSchema, formSlugSchema } from '../../../../utils/form-defs'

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

  const existing = await getFormByIdOrThrow(db, siteId, formIdentifier)
  if (body.slug !== undefined && body.slug !== existing.slug) await assertFormSlugAvailable(db, siteId, body.slug, existing.id)

  const update = db.update(forms)
    .set({
      ...body,
      ...(body.successMessage !== undefined ? { successMessage: body.successMessage?.trim() || null } : {}),
      updatedAt: sql`(datetime('now'))`,
    })
    .where(and(eq(forms.id, formIdentifier), eq(forms.siteId, siteId)))

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'update', resource: 'form', resourceId: formIdentifier, before: existing, after: body,
  })
  await batchWithAudit(db, [update], auditInsert)

  // Public form-render route (api/public/forms/[formIdentifier].get.ts) is now edge-cached
  // by slug — purge the old slug's entry, plus the new one if the slug itself changed.
  const purgeSlugs = new Set([existing.slug, ...(body.slug ? [body.slug] : [])])
  await purgeEdgeCache(event, [...purgeSlugs].map(slug => `/api/public/forms/${slug}`))

  return { id: formIdentifier }
})

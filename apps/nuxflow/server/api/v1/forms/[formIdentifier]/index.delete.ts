import { defineEventHandler, getRouterParam } from 'h3'
import { forms } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { getFormByIdOrThrow } from '../../../../utils/resource-queries'
import { buildAuditLogInsert, batchWithAudit } from '../../../../utils/audit'
import { requireSiteId } from '../../../../utils/site-context'
import { deleteFormFiles } from '../../../../utils/form-files'
import { purgeEdgeCache } from '../../../../utils/edge-cache'

// Deletes a form with its submissions (they cascade) and every file people uploaded to it.
// Admin only: the submissions are people's data. Pages with a Form block pointing at it show
// "This form is not available" afterwards.
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const formIdentifier = getRouterParam(event, 'formIdentifier')!

  const form = await getFormByIdOrThrow(db, siteId, formIdentifier, 'Form not found', { id: true, name: true, slug: true })
  await batchWithAudit(db, [db.delete(forms).where(and(eq(forms.id, form.id), eq(forms.siteId, siteId)))], buildAuditLogInsert(event, userId, {
    action: 'delete', resource: 'form', resourceId: form.id, before: form,
  }))
  await deleteFormFiles(event, siteId, [form.id])
  await purgeEdgeCache(event, [`/api/public/forms/${form.slug}`])
  return noContent(event)
})

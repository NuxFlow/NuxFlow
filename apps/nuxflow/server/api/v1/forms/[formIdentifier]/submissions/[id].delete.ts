import { defineEventHandler, getRouterParam } from 'h3'
import { formSubmissions } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { useDb } from '../../../../../utils/db'
import { requireRole } from '../../../../../utils/permissions'
import { getFormByIdOrThrow } from '../../../../../utils/resource-queries'
import { buildAuditLogInsert, batchWithAudit } from '../../../../../utils/audit'
import { requireSiteId } from '../../../../../utils/site-context'
import { deleteSubmissionFiles } from '../../../../../utils/form-files'

// Deletes one submission and the files sent with it (Admin → Forms → Submissions) — how a
// person's request to have their answers erased is handled. Admin, like deleting inbox mail.
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const formIdentifier = getRouterParam(event, 'formIdentifier')!
  const id = getRouterParam(event, 'id')!

  const form = await getFormByIdOrThrow(db, siteId, formIdentifier, 'Form not found', { id: true })
  const scope = and(eq(formSubmissions.id, id), eq(formSubmissions.formId, form.id), eq(formSubmissions.siteId, siteId))
  const existing = await db.query.formSubmissions.findFirst({ where: scope, columns: { id: true, status: true, createdAt: true } })
  if (!existing) throw notFound('Submission not found')

  await batchWithAudit(db, [db.delete(formSubmissions).where(scope)], buildAuditLogInsert(event, userId, {
    action: 'delete', resource: 'form_submission', resourceId: id, before: existing,
  }))
  await deleteSubmissionFiles(event, siteId, form.id, [id])
  return noContent(event)
})

import { defineEventHandler, getRouterParam } from 'h3'
import { and, eq } from 'drizzle-orm'
import { mailingListSubscribers } from '@nuxflow/db/schema'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { writeAuditLog } from '../../../../utils/audit'
import { requireSiteId } from '../../../../utils/site-context'
import { getSignupSettings, removeEmailFromBrevoList } from '../../../../utils/mailing-list'

// Erase someone from the list entirely (a GDPR erasure request). To stop mailing someone
// but remember that they left, mark them unsubscribed instead (PATCH).
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const deleted = await db.delete(mailingListSubscribers)
    .where(and(eq(mailingListSubscribers.id, id), eq(mailingListSubscribers.siteId, siteId)))
    .returning({ id: mailingListSubscribers.id, email: mailingListSubscribers.email })
  if (deleted.length === 0) notFound()

  const settings = await getSignupSettings(event)
  if (settings.brevoListId && deleted[0]?.email) {
    await removeEmailFromBrevoList(event, settings.brevoListId, deleted[0].email).catch((err) => {
      console.error('[mailing-list] Brevo contact removal on erase failed:', err)
    })
  }

  // The address itself isn't written to the audit log — that would keep the personal data
  // the deletion is meant to remove.
  await writeAuditLog(event, userId, { action: 'delete', resource: 'mailing_list_subscriber', resourceId: id })
  return noContent(event)
})

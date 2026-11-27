import { defineEventHandler, getRouterParam } from 'h3'
import { requireRole } from '../../../../utils/permissions'
import { requireSiteId } from '../../../../utils/site-context'
import { writeAuditLog } from '../../../../utils/audit'
import { deleteBackupSnapshot } from '../../../../utils/backup-schedule'

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const deleted = await deleteBackupSnapshot(event, siteId, id)
  if (!deleted) throw notFound('Backup snapshot not found')

  await writeAuditLog(event, userId, {
    action: 'delete',
    resource: 'backup_snapshot',
    resourceId: id,
  })
  return noContent(event)
})

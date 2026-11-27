import { sendStream, defineEventHandler, getRouterParam, setHeader } from 'h3'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { requireSiteId } from '../../../../utils/site-context'
import { getCfBindings } from '../../../../utils/cf-env'
import { readBackupSnapshots } from '../../../../utils/backup-schedule'

export default defineEventHandler(async (event) => {
  await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const snapshots = await readBackupSnapshots(useDb(event), siteId)
  const target = snapshots.find(s => s.id === id)
  if (!target || !target.r2Key.startsWith(`_private/${siteId}/backups/`)) {
    throw notFound('Backup snapshot not found')
  }

  const { r2 } = getCfBindings(event)
  if (!r2) throw httpError({ status: 503, message: 'R2 storage is not configured.' })
  const obj = await r2.get(target.r2Key)
  if (!obj?.body) throw notFound('Backup file is no longer in storage')

  setHeader(event, 'Content-Type', 'application/zip')
  setHeader(event, 'Content-Disposition', `attachment; filename="${target.filename}"`)
  return sendStream(event, obj.body)
})

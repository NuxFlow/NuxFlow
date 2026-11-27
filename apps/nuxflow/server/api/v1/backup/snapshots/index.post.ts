import { defineEventHandler, setResponseStatus } from 'h3'
import { requireRole } from '../../../../utils/permissions'
import { requireSiteId } from '../../../../utils/site-context'
import { createSiteBackupSnapshot } from '../../../../utils/backup-schedule'

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const snapshot = await createSiteBackupSnapshot(event, siteId, 'manual', userId)
  setResponseStatus(event, 201)
  return { snapshot }
})

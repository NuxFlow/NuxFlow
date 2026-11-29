import { defineEventHandler } from 'h3'
import { useDb } from '../../../utils/db'
import { requireRoleOrApiKey } from '../../../utils/permissions'
import { themes } from '@nuxflow/db/schema'
import { eq } from 'drizzle-orm'
import { requireSiteId } from '../../../utils/site-context'

export default defineEventHandler(async (event) => {
  await requireRoleOrApiKey(event, 'admin', 'manage:themes')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const items = await db.query.themes.findMany({ where: eq(themes.siteId, siteId) })
  return { themes: items }
})

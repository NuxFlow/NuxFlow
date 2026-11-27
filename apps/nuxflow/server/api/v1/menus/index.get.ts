import { defineEventHandler } from 'h3'
import { useDb } from '../../../utils/db'
import { requireAuth } from '../../../utils/permissions'
import { menus } from '@nuxflow/db/schema'
import { eq } from 'drizzle-orm'
import { requireSiteId } from '../../../utils/site-context'
import type { AdminMenu } from '../../../../shared/lib/menu-types'

export default defineEventHandler(async (event) => {
  await requireAuth(event)
  const db = useDb(event)
  const siteId = requireSiteId(event)

  const rows = await db.query.menus.findMany({
    where: eq(menus.siteId, siteId),
    columns: { id: true, name: true, location: true, locale: true, items: true, updatedAt: true },
  })

  return { menus: rows satisfies AdminMenu[] }
})

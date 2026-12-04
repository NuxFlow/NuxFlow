import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../utils/audit'
import { getMenuByIdOrThrow } from '../../../utils/resource-queries'
import { menus } from '@nuxflow/db/schema'
import { sql } from 'drizzle-orm'
import { scopedById } from '../../../utils/db-helpers'
import { freeMenuLocation, MENU_LOCATIONS, menuItemsSchema, purgeMenuLocations } from '../../../utils/menus'
import { isValidLocale } from '../../../../shared/lib/site-locale'
import { requireSiteId } from '../../../utils/site-context'

const bodySchema = z.object({
  name: z.string().min(1).max(100).optional(),
  location: z.enum(MENU_LOCATIONS).nullish(),
  // The language it's for (null = the site's own); one menu per location per language.
  locale: z.string().max(20).refine(v => isValidLocale(v), 'Not a language code').nullish(),
  items: menuItemsSchema.optional(),
})

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const body = await parseBody(event, bodySchema)

  const existing = await getMenuByIdOrThrow(db, siteId, id)

  const menuUpdate = db.update(menus)
    .set({
      ...(body.name !== undefined && { name: body.name }),
      ...('location' in body && { location: body.location ?? null }),
      ...('locale' in body && { locale: body.locale ?? null }),
      ...(body.items !== undefined && { items: body.items as unknown[] }),
      updatedAt: sql`(datetime('now'))`,
    })
    .where(scopedById(menus.id, id, menus.siteId, siteId))

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'update',
    resource: 'menu',
    resourceId: id,
    before: existing,
    after: body,
  })

  // One menu per place: taking a location frees it from whichever menu had it.
  const nextLocale = 'locale' in body ? (body.locale ?? null) : existing.locale
  const nextLocation = 'location' in body ? (body.location ?? null) : existing.location
  const freeLocation = nextLocation && ('location' in body || 'locale' in body) ? [freeMenuLocation(db, siteId, nextLocation, id, nextLocale)] : []
  await batchWithAudit(db, [...freeLocation, menuUpdate], auditInsert)

  // Both the old and the new location: covers a move as well as an in-place items edit.
  const newLocation = 'location' in body ? (body.location ?? null) : existing.location
  await purgeMenuLocations(event, siteId, [existing.location, newLocation], id)

  return { ok: true }
})

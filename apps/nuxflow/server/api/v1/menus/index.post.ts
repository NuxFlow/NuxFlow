import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../utils/audit'
import { menus } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { notFound } from '../../../utils/response'
import { ulid } from 'ulid'
import { copyMenuItems, freeMenuLocation, MENU_LOCATIONS, purgeMenuLocations } from '../../../utils/menus'
import { isValidLocale } from '../../../../shared/lib/site-locale'
import { requireSiteId } from '../../../utils/site-context'

const bodySchema = z.object({
  name: z.string().min(1).max(100),
  location: z.enum(MENU_LOCATIONS).nullish(),
  // The language it's for (null = the site's own); one menu per location per language.
  locale: z.string().max(20).refine(v => isValidLocale(v), 'Not a language code').nullish(),
  // Duplicate: start with a copy of this menu's items (another menu on the same site).
  copyFrom: z.string().max(40).optional(),
})

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const body = await parseBody(event, bodySchema)

  let items: unknown[] = []
  if (body.copyFrom) {
    const [source] = await db.select({ items: menus.items }).from(menus)
      .where(and(eq(menus.id, body.copyFrom), eq(menus.siteId, siteId))).limit(1)
    if (!source) throw notFound('Menu not found')
    // Each item gets a fresh id, so the copy and the original can be edited apart.
    items = copyMenuItems(source.items)
  }

  const id = ulid()
  const menuInsert = db.insert(menus).values({ id, siteId, name: body.name, location: body.location ?? null, locale: body.locale ?? null, items })

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'create',
    resource: 'menu',
    resourceId: id,
    after: { name: body.name, location: body.location ?? null, ...(body.copyFrom && { copiedFrom: body.copyFrom }) },
  })

  const freeLocation = body.location ? [freeMenuLocation(db, siteId, body.location, id, body.locale ?? null)] : []
  await batchWithAudit(db, [...freeLocation, menuInsert], auditInsert)
  await purgeMenuLocations(event, siteId, [body.location])

  return { id }
})

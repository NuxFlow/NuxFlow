import { defineEventHandler, getRouterParam } from 'h3'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { themes } from '@nuxflow/db/schema'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { writeAuditLog } from '../../../../utils/audit'
import { getThemeCSS, getThemeDemo, putThemeCSS, putThemeDemo } from '../../../../utils/cf-theme-kv'
import { requireSiteId } from '../../../../utils/site-context'
import { created } from '../../../../utils/response'

/** Duplicates an installed CSS theme (copying its CSS, optional demo content, and thumbnail). */
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const orig = await db.query.themes.findFirst({
    where: and(eq(themes.id, id), eq(themes.siteId, siteId)),
  })
  if (!orig) throw notFound('Theme not found')
  if (!orig.hasCss) throw badRequest('Only CSS themes can be duplicated')

  const [css, demo] = await Promise.all([
    getThemeCSS(event, siteId, orig.id, orig.cssVersion),
    getThemeDemo(event, siteId, orig.id),
  ])

  const newId = ulid()
  const copyName = `${orig.name} (Copy)`.slice(0, 200)

  await db.insert(themes).values({
    id: newId,
    siteId,
    packageName: `@dynamic/theme-${newId}`,
    name: copyName,
    version: orig.version,
    isActive: false,
    hasCss: true,
    settings: orig.settings ?? undefined,
  })

  await putThemeCSS(event, siteId, newId, css ?? '')
  if (demo) await putThemeDemo(event, siteId, newId, demo)

  await writeAuditLog(event, userId, {
    action: 'create',
    resource: 'theme',
    resourceId: newId,
    after: { name: copyName, duplicatedFrom: orig.id },
  })

  return created(event, { id: newId, name: copyName })
})

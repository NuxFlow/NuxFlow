import { defineEventHandler, getRouterParam, setHeader } from 'h3'
import { and, eq } from 'drizzle-orm'
import { zipSync, strToU8 } from 'fflate'
import { themes } from '@nuxflow/db/schema'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { getThemeCSS, getThemeDemo } from '../../../../utils/cf-theme-kv'
import { requireSiteId } from '../../../../utils/site-context'
import { slugify } from '../../../../../shared/lib/slug'

/** Exports an installed CSS theme as a re-installable .zip package (theme.json, theme.css, optional demo.json). */
export default defineEventHandler(async (event) => {
  await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const theme = await db.query.themes.findFirst({
    where: and(eq(themes.id, id), eq(themes.siteId, siteId)),
  })
  if (!theme) throw notFound('Theme not found')
  if (!theme.hasCss) throw badRequest('Only CSS themes can be exported')

  const [css, demo] = await Promise.all([
    getThemeCSS(event, siteId, theme.id, theme.cssVersion),
    getThemeDemo(event, siteId, theme.id),
  ])

  const meta = {
    name: theme.name,
    version: theme.version,
    ...((theme.settings as { thumbnail?: string } | null)?.thumbnail ? { thumbnail: (theme.settings as { thumbnail?: string }).thumbnail } : {}),
  }

  const files: Record<string, Uint8Array> = {
    'theme.json': strToU8(JSON.stringify(meta, null, 2)),
    'theme.css': strToU8(css ?? ''),
    ...(demo ? { 'demo.json': strToU8(demo) } : {}),
  }
  const archive = zipSync(files)
  const filename = `${slugify(theme.name) || 'theme'}-theme.zip`

  setHeader(event, 'Content-Type', 'application/zip')
  setHeader(event, 'Content-Disposition', `attachment; filename="${filename}"`)
  return archive
})

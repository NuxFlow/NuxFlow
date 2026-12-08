import { defineEventHandler } from 'h3'
import { useDb } from '../../../utils/db'
import { requireRoleOrApiKey } from '../../../utils/permissions'
import { themes } from '@nuxflow/db/schema'
import { eq } from 'drizzle-orm'
import { requireSiteId } from '../../../utils/site-context'
import { STARTER_THEME_PREFIX } from '../../../utils/starters/apply'
import { getStarterCatalog } from '../../../utils/starters/catalog'
import { summarizeCatalogEntry } from '../../../../shared/lib/starters'

export default defineEventHandler(async (event) => {
  await requireRoleOrApiKey(event, 'admin', 'manage:themes')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const items = await db.query.themes.findMany({ where: eq(themes.siteId, siteId) })

  const needsStarterThumb = items.some(
    t => t.packageName.startsWith(STARTER_THEME_PREFIX) && !t.settings?.thumbnail,
  )
  if (!needsStarterThumb) return { themes: items }

  try {
    const { catalog } = await getStarterCatalog()
    if (!catalog) return { themes: items }
    const previewById = new Map(
      catalog.starters.map(entry => [entry.id, summarizeCatalogEntry(entry, catalog.url).previewUrl]),
    )
    return {
      themes: items.map((t) => {
        if (!t.packageName.startsWith(STARTER_THEME_PREFIX) || t.settings?.thumbnail) return t
        const starterId = t.packageName.slice(STARTER_THEME_PREFIX.length)
        const previewUrl = previewById.get(starterId)
        if (!previewUrl) return t
        return { ...t, settings: { ...(t.settings ?? {}), thumbnail: previewUrl } }
      }),
    }
  } catch {
    return { themes: items }
  }
})

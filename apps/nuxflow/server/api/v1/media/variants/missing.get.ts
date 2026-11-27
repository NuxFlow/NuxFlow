import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { and, asc, count, eq, inArray, isNull, notInArray, or, gt } from 'drizzle-orm'
import { media } from '@nuxflow/db/schema'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { requireSiteId } from '../../../../utils/site-context'
import { parseQuery } from '../../../../utils/validate'
import { MEDIA_VARIANT_WIDTHS } from '../../../../../shared/lib/media-types'

const RASTER_MIMES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif']
const MIN_WIDTH = MEDIA_VARIANT_WIDTHS[0]

const querySchema = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(25),
  skipIds: z.string().max(4000).optional(),
})

/**
 * Lists R2 raster images on this site that do not have pre-generated responsive variants yet,
 * so the Media Library's "Generate image sizes" action can backfill them in batches in the browser.
 */
export default defineEventHandler(async (event) => {
  await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const { limit, skipIds: rawSkip } = parseQuery(event, querySchema)

  const skipIds = (rawSkip ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
    .slice(0, 200)

  const baseConditions = [
    eq(media.siteId, siteId),
    eq(media.storageProvider, 'r2'),
    inArray(media.mimeType, RASTER_MIMES),
    isNull(media.variants),
    or(isNull(media.width), gt(media.width, MIN_WIDTH)),
  ]
  if (skipIds.length > 0) {
    baseConditions.push(notInArray(media.id, skipIds))
  }
  const where = and(...baseConditions)!

  const [[totalRow], items] = await Promise.all([
    db.select({ n: count() }).from(media).where(where),
    db.select({
      id: media.id,
      url: media.url,
      originalName: media.originalName,
      mimeType: media.mimeType,
      width: media.width,
      height: media.height,
    })
      .from(media)
      .where(where)
      .orderBy(asc(media.createdAt), asc(media.id))
      .limit(limit),
  ])

  const total = totalRow?.n ?? 0
  return {
    total,
    items,
    hasMore: total > items.length,
  }
})

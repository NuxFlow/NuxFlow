import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../utils/db'
import { parseQuery } from '../../../utils/validate'
import { requireAuth } from '../../../utils/permissions'
import { parsePagination } from '../../../utils/pagination'
import { paginate, countRows } from '@nuxflow/db/queries'
import { media } from '@nuxflow/db/schema'
import { and, asc, eq, isNull, desc, like, or, sql, type SQL } from 'drizzle-orm'
import { requireSiteId } from '../../../utils/site-context'

const querySchema = z.object({
  // 'null' or '' lists the files outside any folder; absent lists everything.
  folderId: z.string().max(100).optional(),
  sort: z.enum(['name', 'newest', 'oldest', 'largest']).optional(),
  // Find by file name, alt text or caption; filter by kind of file.
  q: z.string().trim().max(200).optional(),
  kind: z.enum(['image', 'video', 'audio', 'document']).optional(),
  page: z.string().optional(),
  limit: z.string().optional(),
})

export default defineEventHandler(async (event) => {
  await requireAuth(event)
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const query = parseQuery(event, querySchema)

  const folderFilter = query.folderId !== undefined
    ? (query.folderId === 'null' || query.folderId === '')
      ? isNull(media.folderId)
      : eq(media.folderId, query.folderId)
    : undefined

  const conditions: (SQL | undefined)[] = [eq(media.siteId, siteId), folderFilter]
  if (query.q) {
    // %, _ and \ typed in are matched literally (escaped), not as LIKE wildcards.
    const pattern = `%${query.q.replace(/[\\%_]/g, ch => `\\${ch}`)}%`
    conditions.push(or(
      sql`${media.originalName} LIKE ${pattern} ESCAPE '\\'`,
      sql`${media.altText} LIKE ${pattern} ESCAPE '\\'`,
      sql`${media.caption} LIKE ${pattern} ESCAPE '\\'`,
    ))
  }
  if (query.kind === 'document') {
    conditions.push(sql`${media.mimeType} NOT LIKE 'image/%' AND ${media.mimeType} NOT LIKE 'video/%' AND ${media.mimeType} NOT LIKE 'audio/%'`)
  }
  else if (query.kind) conditions.push(like(media.mimeType, `${query.kind}/%`))
  const where = and(...conditions)!

  const { page, limit, offset } = parsePagination(query, 60)

  const { items: files, total } = await paginate(
    countRows(db, media, where),
    () => db.query.media.findMany({
      where,
      // `sort=name` gives camera order (DSC_0001, DSC_0002…) for adding a shoot to a
      // gallery; the id tiebreak keeps paging stable when names repeat.
      orderBy: query.sort === 'name'
        ? [asc(media.originalName), asc(media.id)]
        : query.sort === 'oldest'
          ? [asc(media.createdAt), asc(media.id)]
          : query.sort === 'largest'
            ? [desc(media.size), asc(media.id)]
            : [desc(media.createdAt)],
      limit,
      offset,
      // Explicit projection — the admin media grid (app/pages/admin/media/index.vue)
      // only reads these columns. `metadata` is deliberately excluded: it's an
      // unbounded JSON blob (currently just EXIF data, but with no size cap in the
      // schema) that's only used to populate the detail modal's EXIF panel, which is
      // a non-critical nicety. `storageKey` is excluded because the frontend never
      // reads it.
      //
      // `url` IS kept, even though it's unbounded too: the grid renders it directly
      // via `<img :src="file.url">` for every storage provider, so dropping it would
      // break thumbnails, not just save bytes. It's only actually large when the
      // active provider is the `local` base64-data-URI fallback (512 KB cap) — for
      // the common case (R2 / Cloudflare Images) it's a short link, so
      // keeping it costs nothing there. There's no separate thumbnail representation
      // to fetch instead, so this is accepted as the local-fallback path's documented
      // last-resort cost rather than solved here.
      columns: {
        id: true,
        folderId: true,
        filename: true,
        originalName: true,
        mimeType: true,
        size: true,
        width: true,
        height: true,
        url: true,
        altText: true,
        caption: true,
        focalX: true,
        focalY: true,
        variants: true,
        storageProvider: true,
        uploadedBy: true,
        createdAt: true,
      },
    }),
  )

  return { files, page, limit, total }
})

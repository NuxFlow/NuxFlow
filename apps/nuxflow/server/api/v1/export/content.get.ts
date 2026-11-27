import { defineEventHandler, sendStream, setHeader } from 'h3'
import { z } from 'zod'
import { strToU8, Zip, ZipDeflate } from 'fflate'
import { and, asc, eq, gt } from 'drizzle-orm'
import { contentItems, contentTypes } from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'
import { parseQuery } from '../../../utils/validate'
import { requireRole } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'
import { writeAuditLog } from '../../../utils/audit'
import { pageToMarkdown } from '../../../utils/markdown'
import { waitUntil } from '../../../utils/cf-env'

const EXPORT_CHUNK_SIZE = 500
const EXPORT_MAX_ITEMS = 20_000

const querySchema = z.object({
  format: z.enum(['json', 'csv', 'markdown']).default('json'),
  type: z.string().min(1).max(64).optional(),
})

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const { format, type } = parseQuery(event, querySchema)

  const types = await db.query.contentTypes.findMany({
    where: eq(contentTypes.siteId, siteId),
    columns: { id: true, slug: true },
  })
  const typeSlugById = new Map(types.map(t => [t.id, t.slug]))
  const matchedType = type ? types.find(t => t.slug === type) : undefined

  const baseWhere = matchedType
    ? and(eq(contentItems.siteId, siteId), eq(contentItems.typeId, matchedType.id))
    : eq(contentItems.siteId, siteId)

  // Keyset pagination in chunks of 500 keeps D1 query memory & Worker heap bounded.
  async function* iterateContentChunks() {
    if (type && !matchedType) return
    let cursor: string | null = null
    let yielded = 0
    while (yielded < EXPORT_MAX_ITEMS) {
      const batchSize = Math.min(EXPORT_CHUNK_SIZE, EXPORT_MAX_ITEMS - yielded)
      const rows: (typeof contentItems.$inferSelect)[] = await db.query.contentItems.findMany({
        where: cursor ? and(baseWhere, gt(contentItems.id, cursor)) : baseWhere,
        orderBy: [asc(contentItems.id)],
        limit: batchSize,
      })
      if (!rows.length) break
      yield rows
      yielded += rows.length
      if (rows.length < batchSize) break
      cursor = rows[rows.length - 1]!.id
    }
  }

  const suffix = type ? `-${type.replace(/[^\w-]/g, '')}` : ''

  if (format === 'markdown') {
    setHeader(event, 'Content-Type', 'application/zip')
    setHeader(event, 'Content-Disposition', `attachment; filename="content-export${suffix}-markdown.zip"`)

    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
    const writer = writable.getWriter()
    let pending: Promise<void> = Promise.resolve()
    let zipError: Error | null = null
    const zip = new Zip((err, chunk) => {
      if (err) {
        zipError = err
        return
      }
      pending = pending.then(() => writer.write(chunk))
    })

    waitUntil(event, (async () => {
      let exportedCount = 0
      const usedPaths = new Set<string>()
      try {
        for await (const chunkRows of iterateContentChunks()) {
          for (const item of chunkRows) {
            exportedCount++
            const typeSlug = sanitizePathSegment(typeSlugById.get(item.typeId) ?? 'content')
            const safeSlug = sanitizePathSegment(item.slug || item.id)
            const localeTag = item.locale && item.locale !== 'en' ? `.${sanitizePathSegment(item.locale)}` : ''
            let path = `${typeSlug}/${safeSlug}${localeTag}.md`
            let n = 2
            while (usedPaths.has(path)) {
              path = `${typeSlug}/${safeSlug}${localeTag}-${n++}.md`
            }
            usedPaths.add(path)

            const url = typeSlug === 'page'
              ? `/${item.slug}`
              : typeSlug === 'post'
                ? `/blog/${item.slug}`
                : `/${typeSlug}/${item.slug}`
            const md = pageToMarkdown({
              title: item.title,
              url,
              description: item.seoDescription || item.excerpt,
              publishedAt: item.publishedAt,
              updatedAt: item.updatedAt,
              locale: item.locale,
            }, item.content)

            const entry = new ZipDeflate(path, { level: 1 })
            zip.add(entry)
            entry.push(strToU8(md), true)
            await pending
            if (zipError) throw zipError
          }
        }
        zip.end()
        await pending
        if (zipError) throw zipError
        await writer.close()
        await writeAuditLog(event, userId, {
          action: 'export',
          resource: 'content',
          after: { format, type: type ?? 'all', count: exportedCount },
        })
      } catch (err) {
        console.error('[export/content] Streaming markdown zip failed:', err)
        await writer.abort(err).catch(() => {})
      }
    })())

    return sendStream(event, readable)
  }

  const items: typeof contentItems.$inferSelect[] = []
  for await (const chunkRows of iterateContentChunks()) {
    items.push(...chunkRows)
  }

  await writeAuditLog(event, userId, {
    action: 'export',
    resource: 'content',
    after: { format, type: type ?? 'all', count: items.length },
  })

  if (format === 'csv') {
    const header = [
      'id',
      'type',
      'title',
      'slug',
      'status',
      'visibility',
      'locale',
      'excerpt',
      'seoTitle',
      'seoDescription',
      'publishedAt',
      'createdAt',
      'updatedAt',
    ].join(',')
    const rows = items.map(i => [
      i.id,
      typeSlugById.get(i.typeId) ?? '',
      i.title,
      i.slug,
      i.status,
      i.visibility,
      i.locale,
      i.excerpt,
      i.seoTitle,
      i.seoDescription,
      i.publishedAt,
      i.createdAt,
      i.updatedAt,
    ].map(csvCell).join(','))
    setHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
    setHeader(event, 'Content-Disposition', `attachment; filename="content-export${suffix}.csv"`)
    return [header, ...rows].join('\n')
  }

  // Strip internal preview secrets and page password hashes before exporting JSON.
  const sanitized = items.map((item) => {
    const {
      previewToken: _previewToken,
      previewTokenExpiresAt: _previewTokenExpiresAt,
      settings,
      ...rest
    } = item
    let safeSettings = settings
    if (settings && typeof settings === 'object' && 'passwordHash' in settings) {
      const { passwordHash: _passwordHash, ...cleanSettings } = settings
      safeSettings = cleanSettings
    }
    return {
      ...rest,
      contentType: typeSlugById.get(item.typeId) ?? null,
      settings: safeSettings,
    }
  })

  setHeader(event, 'Content-Type', 'application/json; charset=utf-8')
  setHeader(event, 'Content-Disposition', `attachment; filename="content-export${suffix}.json"`)
  return JSON.stringify(sanitized)
})

function sanitizePathSegment(raw: string): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned && cleaned !== '.' && cleaned !== '..' ? cleaned : 'item'
}

// RFC 4180 quoting (embedded quotes are doubled, not backslash-escaped), plus a leading
// apostrophe on values a spreadsheet would otherwise evaluate as a formula — titles are
// author-controlled, and this file is opened by admins in Excel/Sheets.
function csvCell(value: unknown): string {
  let s = value == null ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  return `"${s.replace(/"/g, '""')}"`
}

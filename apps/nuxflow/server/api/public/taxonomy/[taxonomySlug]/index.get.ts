import { defineEventHandler, getRouterParam, setHeader } from 'h3'
import { z } from 'zod'
import { useReplicaDb } from '../../../../utils/db'
import { taxonomies } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { withEdgeCache } from '../../../../utils/edge-cache'
import { getPublicTermCounts } from '../../../../utils/taxonomy'
import { requireSiteId } from '../../../../utils/site-context'
import type { TaxonomyOverview } from '../../../../../shared/lib/listing-types'

const CACHE_MAX_AGE = 300

// A tag list can run to thousands; one page of 3,000 links is no use to a reader and a
// heavy page to render. A hierarchical taxonomy stays whole (its tree can't be cut into
// pages sensibly, and categories stay few).
const OVERVIEW_PAGE_SIZE = 200

const querySchema = z.object({ page: z.coerce.number().int().min(1).max(10000).catch(1).optional() })

// Overview page data for /{taxonomy}: every term that lists at least one published,
// public item (directly or through a sub-term), with counts. Lives at index.get.ts inside
// the [taxonomySlug]/ folder rather than as a sibling [taxonomySlug].get.ts file, which
// is the flat-file-beside-folder pattern CLAUDE.md warns trips Nitro's $fetch typing.
export default defineEventHandler(async (event) => {
  const db = useReplicaDb(event)
  const siteId = requireSiteId(event)
  const taxonomySlug = getRouterParam(event, 'taxonomySlug')!
  const requestedPage = parseQuery(event, querySchema).page ?? 1

  setHeader(event, 'Cache-Control', `public, max-age=${CACHE_MAX_AGE}, stale-while-revalidate=3600`)

  return withEdgeCache(event, CACHE_MAX_AGE, async () => {
    const taxonomy = await db.query.taxonomies.findFirst({
      where: and(eq(taxonomies.siteId, siteId), eq(taxonomies.slug, taxonomySlug)),
      columns: { id: true, slug: true, name: true, description: true, isHierarchical: true, noindex: true },
    })
    if (!taxonomy) throw notFound('Taxonomy not found')

    const all = (await getPublicTermCounts(db, siteId, taxonomy.id)).filter(t => t.total > 0)
    const { id: _id, ...rest } = taxonomy
    if (taxonomy.isHierarchical || all.length <= OVERVIEW_PAGE_SIZE) {
      return { taxonomy: rest, terms: all, page: 1, totalPages: 1, pageSize: all.length, totalTerms: all.length } satisfies TaxonomyOverview
    }
    const totalPages = Math.ceil(all.length / OVERVIEW_PAGE_SIZE)
    const page = Math.min(requestedPage, totalPages)
    const terms = all.slice((page - 1) * OVERVIEW_PAGE_SIZE, page * OVERVIEW_PAGE_SIZE)
    return { taxonomy: rest, terms, page, totalPages, pageSize: OVERVIEW_PAGE_SIZE, totalTerms: all.length } satisfies TaxonomyOverview
  })
})

import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../../utils/db'
import { requireAuth } from '../../../../utils/permissions'
import { getTaxonomyByIdOrThrow } from '../../../../utils/resource-queries'
import { IN_LIST_CHUNK } from '../../../../utils/db-helpers'
import { contentTaxonomyTerms, taxonomyTerms } from '@nuxflow/db/schema'
import { and, asc, eq, inArray, or, sql, type SQL } from 'drizzle-orm'
import { chunk } from '#shared/lib/array'
import { requireSiteId } from '../../../../utils/site-context'

// The editor's picker on a big taxonomy asks for just what it shows: the item's own terms
// (`ids`) and matches for what's typed (`q`), names only (`lean`). With no options this is
// the full list the Categories & tags page uses.
const querySchema = z.object({
  lean: z.literal('1').optional(),
  q: z.string().trim().max(100).optional(),
  ids: z.string().max(6000).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
})

const MAX_IDS = 200

export default defineEventHandler(async (event) => {
  await requireAuth(event)
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const taxonomyId = getRouterParam(event, 'id')!
  const query = parseQuery(event, querySchema)

  await getTaxonomyByIdOrThrow(db, siteId, taxonomyId)

  const lean = query.lean === '1'
  const columns = {
    id: taxonomyTerms.id,
    slug: taxonomyTerms.slug,
    name: taxonomyTerms.name,
    parentId: taxonomyTerms.parentId,
    sortOrder: taxonomyTerms.sortOrder,
    ...(lean
      ? {}
      : {
          description: taxonomyTerms.description,
          seoTitle: taxonomyTerms.seoTitle,
          seoDescription: taxonomyTerms.seoDescription,
          ogImage: taxonomyTerms.ogImage,
          createdAt: taxonomyTerms.createdAt,
          // Items of any status tagged with the term directly — what an editor needs to judge
          // whether a term is in use before renaming or deleting it.
          // "taxonomy_terms"."id" in full: in a select list Drizzle writes a column as a bare
          // name, and a bare "id" would mean an inner table's own id if it ever had one.
          count: sql<number>`(SELECT count(*) FROM ${contentTaxonomyTerms} WHERE ${contentTaxonomyTerms.termId} = "taxonomy_terms"."id")`,
        }),
  }

  const select = (extra?: SQL) => {
    const q = db.select(columns)
      .from(taxonomyTerms)
      .where(and(eq(taxonomyTerms.taxonomyId, taxonomyId), extra))
      .orderBy(asc(taxonomyTerms.sortOrder), asc(taxonomyTerms.name))
    return query.limit ? q.limit(query.limit) : q
  }

  let rows: Awaited<ReturnType<typeof select>>
  if (query.ids !== undefined) {
    const ids = [...new Set(query.ids.split(',').map(s => s.trim()).filter(Boolean))].slice(0, MAX_IDS)
    rows = []
    for (const part of chunk(ids, IN_LIST_CHUNK)) rows.push(...await select(inArray(taxonomyTerms.id, part)))
  }
  else if (query.q) {
    const needle = query.q.toLowerCase()
    // instr() rather than LIKE, so % and _ typed in the box are just characters.
    rows = await select(or(
      sql`instr(lower(${taxonomyTerms.name}), ${needle}) > 0`,
      sql`instr(${taxonomyTerms.slug}, ${needle}) > 0`,
    ))
  }
  else {
    rows = await select()
  }

  return { terms: rows.map(r => ('count' in r ? { ...r, count: Number(r.count) } : r)) }
})

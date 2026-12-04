import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../../utils/audit'
import { getTaxonomyByIdOrThrow } from '../../../../utils/resource-queries'
import { created } from '../../../../utils/response'
import { TAXONOMY_SLUG_RE, assertValidTermParent, purgeTaxonomyCache, slugify, termArchivePath } from '../../../../utils/taxonomy'
import { saveRedirects } from '../../../../utils/redirects'
import { taxonomyTerms } from '@nuxflow/db/schema'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { chunk } from '#shared/lib/array'
import { ulid } from 'ulid'
import { requireSiteId } from '../../../../utils/site-context'

const createSchema = z.object({
  name: z.string().trim().min(1).max(200),
  // Derived from the name when omitted.
  slug: z.string().trim().max(200).optional(),
  description: z.string().max(500).nullish(),
  parentId: z.string().nullish(),
  sortOrder: z.number().int().min(-100000).max(100000).optional(),
  seoTitle: z.string().max(200).nullish(),
  seoDescription: z.string().max(500).nullish(),
  ogImage: z.string().max(2048).nullish(),
})

// Saves the manual order of one group of sibling terms in one request. (An action on
// this route rather than a new route file: one more typed route address trips TS2589.)
const reorderSchema = z.object({
  action: z.literal('reorder'),
  parentId: z.string().nullable(),
  termIds: z.array(z.string()).min(1).max(20000),
})

const bodySchema = z.union([reorderSchema, createSchema])

// 3 bound values per row + the taxonomy id stays under D1's 100-parameter cap.
const REORDER_ROWS_PER_STATEMENT = 30

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const taxonomyId = getRouterParam(event, 'id')!
  const body = await parseBody(event, bodySchema)

  const taxonomy = await getTaxonomyByIdOrThrow(db, siteId, taxonomyId)

  if ('action' in body) {
    const siblings = await db.select({ id: taxonomyTerms.id, sortOrder: taxonomyTerms.sortOrder })
      .from(taxonomyTerms)
      .where(and(
        eq(taxonomyTerms.taxonomyId, taxonomyId),
        body.parentId ? eq(taxonomyTerms.parentId, body.parentId) : isNull(taxonomyTerms.parentId),
      ))
    // The whole group, each once: a partial or stale list would leave two terms on one number.
    const known = new Map(siblings.map(t => [t.id, t.sortOrder]))
    if (new Set(body.termIds).size !== body.termIds.length || body.termIds.length !== known.size || body.termIds.some(id => !known.has(id))) {
      conflict('The list of terms has changed — reload the page and try again')
    }
    const changed = body.termIds.map((id, order) => ({ id, order })).filter(t => known.get(t.id) !== t.order)
    if (changed.length === 0) return { updated: 0 }

    const writes = chunk(changed, REORDER_ROWS_PER_STATEMENT).map(rows => db.update(taxonomyTerms)
      .set({ sortOrder: sql`CASE ${taxonomyTerms.id} ${sql.join(rows.map(r => sql`WHEN ${r.id} THEN ${r.order}`), sql` `)} END` })
      .where(and(eq(taxonomyTerms.taxonomyId, taxonomyId), inArray(taxonomyTerms.id, rows.map(r => r.id)))))
    const auditInsert = buildAuditLogInsert(event, userId, {
      action: 'reorder',
      resource: 'taxonomy',
      resourceId: taxonomyId,
      after: { parentId: body.parentId, termIds: body.termIds },
    })
    await batchWithAudit(db, writes, auditInsert)
    // Order shows on the taxonomy's overview page and in its listings.
    await purgeTaxonomyCache(event, db, { taxonomySlugs: [taxonomy.slug] })
    return { updated: changed.length }
  }

  const slug = body.slug || slugify(body.name)
  if (!slug) validationError('Enter a slug — the name has no letters or digits to build one from')
  if (!TAXONOMY_SLUG_RE.test(slug)) validationError('Slugs may only contain lowercase letters, digits, and single dashes')

  const slugConflict = await db.query.taxonomyTerms.findFirst({
    where: and(eq(taxonomyTerms.taxonomyId, taxonomyId), eq(taxonomyTerms.slug, slug)),
    columns: { id: true },
  })
  if (slugConflict) conflict(`A term with the slug "${slug}" already exists in this taxonomy`)

  // parentId has no DB-level FK (taxonomyTerms.parentId is deliberately a plain column —
  // see CLAUDE.md/schema comment on why a self-referencing FK here risks silent data loss
  // on a future migration), so the parent's existence, taxonomy, and the taxonomy being
  // hierarchical at all are all checked here.
  if (body.parentId) await assertValidTermParent(db, taxonomy, null, body.parentId)

  // New terms go to the end of their taxonomy's manual order unless one is given.
  let sortOrder = body.sortOrder
  if (sortOrder === undefined) {
    const [row] = await db.select({ max: sql<number | null>`max(${taxonomyTerms.sortOrder})` })
      .from(taxonomyTerms)
      .where(eq(taxonomyTerms.taxonomyId, taxonomyId))
    sortOrder = row?.max === null || row?.max === undefined ? 0 : Number(row.max) + 1
  }

  const id = ulid()
  const values = {
    id,
    taxonomyId,
    slug,
    name: body.name,
    description: body.description || null,
    parentId: body.parentId || null,
    sortOrder,
    seoTitle: body.seoTitle || null,
    seoDescription: body.seoDescription || null,
    ogImage: body.ogImage || null,
  }

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'create',
    resource: 'taxonomy_term',
    resourceId: id,
    after: values,
  })

  await batchWithAudit(db, [db.insert(taxonomyTerms).values(values)], auditInsert)

  // Drop any stale redirect (e.g. 410 Gone left behind when a previous term with this slug was deleted).
  await saveRedirects(db, siteId, [], { overwrite: true, removeFrom: [termArchivePath(taxonomy.slug, slug)] })

  return created(event, { id, slug })
})

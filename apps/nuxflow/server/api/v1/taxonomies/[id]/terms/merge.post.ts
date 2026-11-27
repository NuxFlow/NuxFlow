import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { and, eq } from 'drizzle-orm'
import { contentTaxonomyTerms, taxonomies, taxonomyTerms } from '@nuxflow/db/schema'
import { useDb } from '../../../../../utils/db'
import { requireRole } from '../../../../../utils/permissions'
import { writeAuditLog } from '../../../../../utils/audit'
import { getTermRefsWithAncestors } from '../../../../../utils/taxonomy'
import { purgeAllPublicPages, purgeContentCache } from '../../../../../utils/edge-cache'
import { requireSiteId } from '../../../../../utils/site-context'

const bodySchema = z.object({
  sourceTermId: z.string().min(1),
  targetTermId: z.string().min(1),
})

/**
 * Merges `sourceTermId` into `targetTermId` within the same taxonomy: moves all content
 * assignments (deduplicating via onConflictDoNothing), reparents child terms to the target
 * (or root if target is a descendant), and deletes the source term.
 */
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const taxonomyId = getRouterParam(event, 'id')!
  const { sourceTermId, targetTermId } = await parseBody(event, bodySchema)

  if (sourceTermId === targetTermId) {
    throw validationError('Choose two different terms to merge.')
  }

  const tax = await db.query.taxonomies.findFirst({
    where: and(eq(taxonomies.id, taxonomyId), eq(taxonomies.siteId, siteId)),
    columns: { id: true, slug: true },
  })
  if (!tax) throw notFound('Taxonomy not found')

  const [source, target] = await Promise.all([
    db.query.taxonomyTerms.findFirst({
      where: and(eq(taxonomyTerms.id, sourceTermId), eq(taxonomyTerms.taxonomyId, taxonomyId)),
    }),
    db.query.taxonomyTerms.findFirst({
      where: and(eq(taxonomyTerms.id, targetTermId), eq(taxonomyTerms.taxonomyId, taxonomyId)),
    }),
  ])
  if (!source || !target) throw notFound('One or both terms were not found in this taxonomy')

  const affectedRefs = await getTermRefsWithAncestors(db, siteId, [sourceTermId, targetTermId])

  // Find items assigned to sourceTermId so we can copy them to targetTermId without PK conflicts.
  const assigned = await db.select({ contentItemId: contentTaxonomyTerms.contentItemId })
    .from(contentTaxonomyTerms)
    .where(eq(contentTaxonomyTerms.termId, sourceTermId))

  for (const row of assigned) {
    await db.insert(contentTaxonomyTerms)
      .values({ contentItemId: row.contentItemId, termId: targetTermId })
      .onConflictDoNothing()
  }

  // Reparent children of source: if target is itself a child of source, move children to source's parent (avoiding a cycle).
  const nextParentId = target.parentId === sourceTermId ? (source.parentId ?? null) : targetTermId
  await db.update(taxonomyTerms)
    .set({ parentId: nextParentId })
    .where(and(eq(taxonomyTerms.taxonomyId, taxonomyId), eq(taxonomyTerms.parentId, sourceTermId)))

  await db.delete(contentTaxonomyTerms).where(eq(contentTaxonomyTerms.termId, sourceTermId))
  await db.delete(taxonomyTerms).where(and(eq(taxonomyTerms.id, sourceTermId), eq(taxonomyTerms.taxonomyId, taxonomyId)))

  await writeAuditLog(event, userId, {
    action: 'merge',
    resource: 'taxonomy_term',
    resourceId: targetTermId,
    before: { sourceTermId, sourceName: source.name },
    after: { targetTermId, targetName: target.name, movedItems: assigned.length },
  })

  await Promise.all([
    purgeContentCache(event, { slugs: [], taxonomyTerms: affectedRefs }),
    purgeAllPublicPages(event, siteId),
  ])

  return { ok: true, movedItems: assigned.length }
})

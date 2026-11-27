import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { and, eq, inArray } from 'drizzle-orm'
import { taxonomies, taxonomyTerms } from '@nuxflow/db/schema'
import { useDb } from '../../../../../utils/db'
import { requireRole } from '../../../../../utils/permissions'
import { writeAuditLog } from '../../../../../utils/audit'
import { getTermRefsWithAncestors } from '../../../../../utils/taxonomy'
import { purgeAllPublicPages, purgeContentCache } from '../../../../../utils/edge-cache'
import { requireSiteId } from '../../../../../utils/site-context'

const bodySchema = z.object({
  termIds: z.array(z.string().min(1)).min(1).max(200),
})

/** Deletes multiple terms from a taxonomy at once; surviving child terms move to root. */
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const taxonomyId = getRouterParam(event, 'id')!
  const { termIds } = await parseBody(event, bodySchema)
  const uniqueIds = [...new Set(termIds)]

  const tax = await db.query.taxonomies.findFirst({
    where: and(eq(taxonomies.id, taxonomyId), eq(taxonomies.siteId, siteId)),
    columns: { id: true },
  })
  if (!tax) throw notFound('Taxonomy not found')

  const existing = await db.select({ id: taxonomyTerms.id })
    .from(taxonomyTerms)
    .where(and(eq(taxonomyTerms.taxonomyId, taxonomyId), inArray(taxonomyTerms.id, uniqueIds)))
  const idsToDelete = existing.map(r => r.id)
  if (!idsToDelete.length) return { deleted: 0 }

  const affectedRefs = await getTermRefsWithAncestors(db, siteId, idsToDelete)

  await db.update(taxonomyTerms)
    .set({ parentId: null })
    .where(and(eq(taxonomyTerms.taxonomyId, taxonomyId), inArray(taxonomyTerms.parentId, idsToDelete)))

  await db.delete(taxonomyTerms)
    .where(and(eq(taxonomyTerms.taxonomyId, taxonomyId), inArray(taxonomyTerms.id, idsToDelete)))

  await writeAuditLog(event, userId, {
    action: 'bulk_delete',
    resource: 'taxonomy_term',
    resourceId: taxonomyId,
    after: { deleted: idsToDelete.length, termIds: idsToDelete },
  })

  await Promise.all([
    purgeContentCache(event, { slugs: [], taxonomyTerms: affectedRefs }),
    purgeAllPublicPages(event, siteId),
  ])

  return { deleted: idsToDelete.length }
})

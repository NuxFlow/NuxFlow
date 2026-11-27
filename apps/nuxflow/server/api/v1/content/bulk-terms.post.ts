import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { and, eq, inArray } from 'drizzle-orm'
import { contentItems, contentTaxonomyTerms, taxonomies, taxonomyTerms } from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { writeAuditLog } from '../../../utils/audit'
import { getTermRefsWithAncestors } from '../../../utils/taxonomy'
import { purgeContentCache } from '../../../utils/edge-cache'
import { requireSiteId } from '../../../utils/site-context'

const bodySchema = z.object({
  itemIds: z.array(z.string().min(1)).min(1).max(200),
  addTermIds: z.array(z.string().min(1)).max(100).default([]),
  removeTermIds: z.array(z.string().min(1)).max(100).default([]),
})

/** Adds and/or removes taxonomy terms across multiple content items at once (editor+). */
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const { itemIds, addTermIds, removeTermIds } = await parseBody(event, bodySchema)

  const uniqueItems = [...new Set(itemIds)]
  const uniqueAdd = [...new Set(addTermIds)]
  const uniqueRemove = [...new Set(removeTermIds)]
  if (!uniqueAdd.length && !uniqueRemove.length) {
    throw validationError('Choose at least one term to add or remove.')
  }

  const [validItems, validTerms] = await Promise.all([
    db.select({ id: contentItems.id, slug: contentItems.slug, status: contentItems.status })
      .from(contentItems)
      .where(and(eq(contentItems.siteId, siteId), inArray(contentItems.id, uniqueItems))),
    db.select({ id: taxonomyTerms.id })
      .from(taxonomyTerms)
      .innerJoin(taxonomies, eq(taxonomies.id, taxonomyTerms.taxonomyId))
      .where(and(eq(taxonomies.siteId, siteId), inArray(taxonomyTerms.id, [...new Set([...uniqueAdd, ...uniqueRemove])]))),
  ])

  const validTermSet = new Set(validTerms.map(t => t.id))
  const addIds = uniqueAdd.filter(id => validTermSet.has(id))
  const removeIds = uniqueRemove.filter(id => validTermSet.has(id))
  const itemIdList = validItems.map(i => i.id)

  if (!itemIdList.length) return { updated: 0 }

  if (addIds.length) {
    for (const contentItemId of itemIdList) {
      for (const termId of addIds) {
        await db.insert(contentTaxonomyTerms)
          .values({ contentItemId, termId })
          .onConflictDoNothing()
      }
    }
  }

  if (removeIds.length) {
    await db.delete(contentTaxonomyTerms)
      .where(and(inArray(contentTaxonomyTerms.contentItemId, itemIdList), inArray(contentTaxonomyTerms.termId, removeIds)))
  }

  await writeAuditLog(event, userId, {
    action: 'bulk_update_terms',
    resource: 'content_item',
    resourceId: itemIdList[0]!,
    after: { itemCount: itemIdList.length, addTermIds: addIds, removeTermIds: removeIds },
  })

  const publishedSlugs = validItems.filter(i => i.status === 'published').map(i => i.slug)
  await purgeContentCache(event, {
    published: publishedSlugs.length > 0,
    slugs: publishedSlugs,
    taxonomyTerms: await getTermRefsWithAncestors(db, siteId, [...new Set([...addIds, ...removeIds])]),
  })

  return { updated: itemIdList.length }
})

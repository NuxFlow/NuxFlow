import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { contentItems, contentTaxonomyTerms, contentTypes, products } from '@nuxflow/db/schema'
import { useDb } from './db'
import { getContentItemOrThrow } from './content-queries'
import { assertNotTrashed } from './content-trash'
import { contentSlugProblem } from './taxonomy'
import { assertWithinPlan } from './hosting-plans'
import { buildAuditLogInsert, batchWithAudit } from './audit'
import { validationError } from './response'

/**
 * Admin → Content → Duplicate: a new draft copy of an item — its content, SEO, settings,
 * custom fields, event details and terms — owned by whoever copied it, at a free
 * `<slug>-copy` address. Nothing about it is published, so nothing public changes.
 * Products aren't copied (their variants have ids of their own, and stock): an honest
 * refusal beats a product with no prices.
 */
export async function duplicateContentItem(event: H3Event, siteId: string, sourceId: string, userId: string): Promise<{ id: string; slug: string }> {
  const db = useDb(event)
  const src = await getContentItemOrThrow(db, siteId, sourceId)
  assertNotTrashed(src)
  const isProduct = await db.query.products.findFirst({ where: and(eq(products.contentItemId, src.id), eq(products.siteId, siteId)), columns: { contentItemId: true } })
  const type = await db.query.contentTypes.findFirst({ where: and(eq(contentTypes.id, src.typeId), eq(contentTypes.siteId, siteId)), columns: { slug: true } })
  if (isProduct || type?.slug === 'product') validationError('Products can’t be duplicated yet. Create a new product instead.')
  await assertWithinPlan(event, 'content')

  const base = src.slug === 'home' ? 'home-copy' : `${src.slug}-copy`.slice(0, 480)
  let slug = base
  for (let n = 2; await contentSlugProblem(db, siteId, slug); n++) {
    if (n > 50) validationError('Couldn’t find a free address for the copy. Rename the original and try again.')
    slug = `${base}-${n}`
  }

  const terms = await db.query.contentTaxonomyTerms.findMany({ where: eq(contentTaxonomyTerms.contentItemId, src.id), columns: { termId: true } })
  const id = ulid()
  const {
    id: _id, slug: _slug, title, status: _status, publishedAt: _publishedAt, scheduledAt: _scheduledAt,
    authorId: _authorId, version: _version, previewToken: _previewToken, previewTokenExpiresAt: _previewTokenExpiresAt,
    createdAt: _createdAt, updatedAt: _updatedAt,
    // The team's note is about the original, not the copy.
    internalNote: _internalNote, internalNoteBy: _internalNoteBy, internalNoteAt: _internalNoteAt,
    // A copy starts as a draft with no take-down date of its own.
    unpublishAt: _unpublishAt,
    ...copied
  } = src
  const insert = db.insert(contentItems).values({
    ...copied,
    id,
    siteId,
    slug,
    title: `${title} (copy)`.slice(0, 500),
    status: 'draft',
    authorId: userId,
  })
  const termInsert = terms.length ? [db.insert(contentTaxonomyTerms).values(terms.map(t => ({ contentItemId: id, termId: t.termId })))] : []
  await batchWithAudit(db, [insert, ...termInsert], buildAuditLogInsert(event, userId, {
    action: 'create',
    resource: 'content_item',
    resourceId: id,
    after: { title: `${title} (copy)`, slug, duplicateOf: src.id },
  }))
  return { id, slug }
}

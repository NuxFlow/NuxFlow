import { contentItems, contentTaxonomyTerms, contentTypes, sites, users } from '../schema'
import { and, desc, eq, inArray, isNull } from 'drizzle-orm'
import type { Db } from './types'

/**
 * Shared by feed.xml.ts and atom.xml.ts — both list the same published/public posts.
 * The site-wide feed is `post` items only (it used to include every page — About,
 * Contact, Privacy…). `termIds` narrows the feed to items tagged with any of them (a
 * per-term feed), of any type, matching that term's archive page.
 */
export async function getPublishedPostsForFeed(db: Db, siteId: string, limit = 20, termIds?: string[], includeContent = true) {
  return db
    .select({
      id: contentItems.id,
      title: contentItems.title,
      slug: contentItems.slug,
      locale: contentItems.locale,
      sourceItemId: contentItems.sourceItemId,
      excerpt: contentItems.excerpt,
      ...(includeContent ? { content: contentItems.content } : {}),
      ogImage: contentItems.ogImage,
      publishedAt: contentItems.publishedAt,
      updatedAt: contentItems.updatedAt,
      authorName: users.name,
    })
    .from(contentItems)
    .leftJoin(users, eq(contentItems.authorId, users.id))
    .where(and(
      eq(contentItems.siteId, siteId),
      eq(contentItems.status, 'published'),
      eq(contentItems.visibility, 'public'),
      // Originals only: a translation isn't a new post (lists skip them too).
      isNull(contentItems.sourceItemId),
      termIds
        ? inArray(contentItems.id, db.selectDistinct({ id: contentTaxonomyTerms.contentItemId })
            .from(contentTaxonomyTerms)
            .where(inArray(contentTaxonomyTerms.termId, termIds.length ? termIds : [''])))
        : inArray(contentItems.typeId, db.select({ id: contentTypes.id }).from(contentTypes)
            .where(and(eq(contentTypes.siteId, siteId), eq(contentTypes.slug, 'post')))),
    ))
    .orderBy(desc(contentItems.publishedAt))
    .limit(limit)
}

export async function getFeedSite(db: Db, siteId: string) {
  return db.query.sites.findFirst({
    where: eq(sites.id, siteId),
    columns: { name: true, domain: true, locale: true },
  })
}

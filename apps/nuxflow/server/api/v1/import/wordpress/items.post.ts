import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { and, eq, inArray } from 'drizzle-orm'
import { ulid } from 'ulid'
import { comments, contentItems, contentTaxonomyTerms, contentTypes, taxonomies, taxonomyTerms, userSiteRoles, users } from '@nuxflow/db/schema'
import { contentSlugShapeProblem, slugify } from '../../../../../shared/lib/slug'
import { requireRole } from '../../../../utils/permissions'
import { useDb } from '../../../../utils/db'
import { assertWithinPlan } from '../../../../utils/hosting-plans'
import { writeAuditLog } from '../../../../utils/audit'
import { htmlToTipTap } from '../../../../utils/html-to-tiptap'
import { getImportContentTypes } from '../../../../utils/wordpress-import'
import { IN_LIST_CHUNK } from '../../../../utils/db-helpers'
import { chunk } from '../../../../../shared/lib/array'
import { requireSiteId } from '../../../../utils/site-context'
import { argon2Hash } from '../../../../utils/argon2'
import { makePageVideosPrivate } from '../../../../utils/stream'
import { syncSearchIndex } from '../../../../utils/search'

const commentSchema = z.object({
  id: z.string().min(1).max(64),
  parentId: z.string().max(64).nullable().optional(),
  author: z.string().max(200),
  authorEmail: z.string().max(200).optional(),
  date: z.string().max(40).nullable().optional(),
  content: z.string().min(1).max(10_000),
  status: z.enum(['approved', 'pending', 'spam', 'trash']).default('approved'),
})

// Content is already rewritten in the browser to point at the imported media, and
// termIds come from the terms step's responses.
const bodySchema = z.object({
  importId: z.string().min(1).max(64),
  items: z.array(z.object({
    slug: z.string().min(1).max(500),
    title: z.string().max(500),
    status: z.enum(['published', 'draft', 'scheduled', 'review']),
    visibility: z.enum(['public', 'members', 'password']).optional(),
    password: z.string().max(128).nullable().optional(),
    postType: z.string().min(1).max(60),
    content: z.string().max(5_000_000),
    excerpt: z.string().max(20_000),
    publishedAt: z.string().max(40).nullable(),
    ogImage: z.string().max(2048).nullable(),
    authorEmail: z.string().max(200).nullable().optional(),
    authorName: z.string().max(200).nullable().optional(),
    seoTitle: z.string().max(200).nullable().optional(),
    seoDescription: z.string().max(500).nullable().optional(),
    focusKeyword: z.string().max(200).nullable().optional(),
    canonicalUrl: z.string().max(500).nullable().optional(),
    socialImage: z.string().max(2048).nullable().optional(),
    metaRobots: z.string().max(60).nullable().optional(),
    fields: z.record(z.string(), z.union([z.string(), z.number()])).nullable().optional(),
    comments: z.array(commentSchema).max(500).optional(),
    termIds: z.array(z.string().max(64)).max(500),
  })).min(1).max(25),
})

function humanizePostType(slug: string): { name: string; singularName: string } {
  const words = slug.split(/[-_]+/).filter(Boolean).map(w => w.charAt(0).toUpperCase() + w.slice(1))
  const singular = words.join(' ') || 'Item'
  const plural = singular.endsWith('s') ? singular : `${singular}s`
  return { name: plural, singularName: singular }
}

// WordPress import, step 4: creates a batch of posts, pages, and custom post types,
// preserving statuses, visibility/passwords, SEO metadata, custom fields, authors, and
// threaded comments. An item whose slug the site already uses is skipped (safe to retry).
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const db = useDb(event)
  const body = await parseBody(event, bodySchema)

  const { pageTypeId, postTypeId } = await getImportContentTypes(db, siteId)

  // Map existing content types on this site and auto-create any imported custom post types.
  const allTypes = await db.query.contentTypes.findMany({
    where: eq(contentTypes.siteId, siteId),
    columns: { id: true, slug: true },
  })
  const typeIdBySlug = new Map<string, string>(allTypes.map(t => [t.slug, t.id]))
  typeIdBySlug.set('page', pageTypeId)
  typeIdBySlug.set('post', postTypeId)

  let customTypesCreated = 0
  for (const item of body.items) {
    const typeSlug = slugify(item.postType) || 'post'
    if (!typeIdBySlug.has(typeSlug)) {
      const newTypeId = ulid()
      const { name, singularName } = humanizePostType(typeSlug)
      await db.insert(contentTypes).values({
        id: newTypeId,
        siteId,
        slug: typeSlug,
        name,
        singularName,
        hasComments: true,
      })
      typeIdBySlug.set(typeSlug, newTypeId)
      customTypesCreated++
    }
  }

  // Match imported author emails / names to existing staff on this site.
  const staffRows = await db
    .select({ id: users.id, email: users.email, name: users.name })
    .from(userSiteRoles)
    .innerJoin(users, eq(userSiteRoles.userId, users.id))
    .where(eq(userSiteRoles.siteId, siteId))
  const authorByEmail = new Map<string, string>()
  const authorByName = new Map<string, string>()
  for (const s of staffRows) {
    if (s.email) authorByEmail.set(s.email.toLowerCase(), s.id)
    if (s.name) authorByName.set(s.name.toLowerCase(), s.id)
  }

  const existingSlugs = new Set((await db.query.contentItems.findMany({
    where: and(eq(contentItems.siteId, siteId), inArray(contentItems.slug, [...new Set(body.items.map(i => i.slug))])),
    columns: { slug: true },
  })).map(r => r.slug))

  // Only this site's terms may be attached — the ids come from the browser.
  const wantedTermIds = [...new Set(body.items.flatMap(i => i.termIds))]
  const validTermIds = new Set<string>()
  for (const part of chunk(wantedTermIds, IN_LIST_CHUNK)) {
    const rows = await db.select({ id: taxonomyTerms.id })
      .from(taxonomyTerms)
      .innerJoin(taxonomies, eq(taxonomyTerms.taxonomyId, taxonomies.id))
      .where(and(inArray(taxonomyTerms.id, part), eq(taxonomies.siteId, siteId)))
    for (const r of rows) validTermIds.add(r.id)
  }

  let imported = 0
  let skipped = 0
  let commentsImported = 0
  // Addresses a taxonomy overview already uses (/{taxonomy}) can't be pages too.
  const taxonomySlugs = new Set((await db.select({ slug: taxonomies.slug }).from(taxonomies).where(eq(taxonomies.siteId, siteId))).map(t => t.slug))

  for (const item of body.items) {
    if (existingSlugs.has(item.slug) || taxonomySlugs.has(item.slug) || contentSlugShapeProblem(item.slug)) {
      skipped++
      continue
    }
    await assertWithinPlan(event, 'content')

    const itemId = ulid()
    const typeSlug = slugify(item.postType) || 'post'
    const typeId = typeIdBySlug.get(typeSlug) ?? postTypeId

    const resolvedAuthorId = (item.authorEmail && authorByEmail.get(item.authorEmail.toLowerCase()))
      || (item.authorName && authorByName.get(item.authorName.toLowerCase()))
      || userId

    // Build settings & visibility (members-only for WP private, password-protected for WP post_password)
    const settings: Record<string, unknown> = {}
    let visibility: 'public' | 'members' | 'password' = item.visibility ?? 'public'
    if (item.socialImage) settings.socialImage = item.socialImage
    if (visibility === 'password') {
      if (item.password) {
        settings.access = 'password'
        settings.passwordHash = await argon2Hash(item.password)
      } else {
        // Fail closed rather than exposing a password-protected item as public.
        visibility = 'members'
        settings.access = 'members'
      }
    } else if (visibility === 'members') {
      settings.access = 'members'
    } else {
      visibility = 'public'
    }

    const scheduledAt = item.status === 'scheduled' ? item.publishedAt : null
    const publishedAt = item.status === 'published' ? item.publishedAt : null

    const contentVal = htmlToTipTap(item.content)
    await db.insert(contentItems).values({
      id: itemId,
      siteId,
      typeId,
      authorId: resolvedAuthorId,
      slug: item.slug,
      title: item.title || '(Untitled)',
      status: item.status,
      visibility,
      content: contentVal,
      excerpt: item.excerpt || null,
      ogImage: item.ogImage,
      seoTitle: item.seoTitle || null,
      seoDescription: item.seoDescription || null,
      focusKeyword: item.focusKeyword || null,
      canonicalUrl: item.canonicalUrl || null,
      metaRobots: item.metaRobots || null,
      settings: Object.keys(settings).length > 0 ? settings : null,
      fields: item.fields && Object.keys(item.fields).length > 0 ? item.fields : null,
      publishedAt,
      scheduledAt,
    })
    existingSlugs.add(item.slug)
    await makePageVideosPrivate(event, siteId, { content: contentVal, visibility })
    // The insert trigger indexes only the excerpt; imported posts are searchable by their text.
    await syncSearchIndex(db, {
      id: itemId, siteId, title: item.title || '(Untitled)', content: contentVal,
      excerpt: item.excerpt || null, seoDescription: item.seoDescription || null, status: item.status, visibility,
    })

    const termIds = [...new Set(item.termIds)].filter(id => validTermIds.has(id))
    if (termIds.length > 0) {
      await db.insert(contentTaxonomyTerms).values(termIds.map(termId => ({ contentItemId: itemId, termId })))
    }

    // Import threaded comments (pre-allocate ULIDs so parentId links resolve in one pass)
    if (item.comments?.length) {
      const idMap = new Map<string, string>()
      for (const c of item.comments) idMap.set(c.id, ulid())
      const commentRows = item.comments.map(c => ({
        id: idMap.get(c.id)!,
        siteId,
        itemId,
        parentId: c.parentId ? (idMap.get(c.parentId) ?? null) : null,
        guestName: c.author || 'Anonymous',
        guestEmail: c.authorEmail || null,
        body: c.content,
        status: c.status,
        ...(c.date ? { createdAt: c.date } : {}),
      }))
      for (const part of chunk(commentRows, 8)) {
        await db.insert(comments).values(part)
      }
      commentsImported += commentRows.length
    }

    imported++
  }

  if (imported > 0) {
    await writeAuditLog(event, userId, {
      action: 'create',
      resource: 'content_item',
      resourceId: 'wordpress-import',
      after: { importId: body.importId, imported, skipped, commentsImported, customTypesCreated },
    })
  }

  return {
    imported,
    skipped,
    ...(commentsImported > 0 ? { commentsImported } : {}),
    ...(customTypesCreated > 0 ? { customTypesCreated } : {}),
  }
})

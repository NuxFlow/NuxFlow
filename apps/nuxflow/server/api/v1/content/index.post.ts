import { defineEventHandler, readBody } from 'h3'
import { z } from 'zod'
import { assertDemoAllowsContent } from '../../../utils/demo-mode'
import { useDb } from '../../../utils/db'
import { requireRole, roleAtLeast, AUTHOR_SETTABLE_STATUSES, getUserSiteRole, type Role } from '../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../utils/audit'
import { aiAssistSchema, aiAuditDetails, auditAction } from '../../../utils/ai-provenance'
import { getContentTypeBySlugOrThrow, getContentItemOrThrow, deriveVisibilityFromSettings, archiveReplacedTranslations } from '../../../utils/content-queries'
import { created } from '../../../utils/response'
import { assertWithinPlan, requirePlanFeature } from '../../../utils/hosting-plans'
import { purgeContentCache } from '../../../utils/edge-cache'
import { makePageVideosPrivate } from '../../../utils/stream'
import { indexablePathsForItems, submitToIndexNow } from '../../../utils/indexnow'
import { waitUntil } from '../../../utils/cf-env'
import { upsertContentEmbedding } from '../../../utils/embeddings'
import { syncSearchIndex } from '../../../utils/search'
import { assertContentSlugAvailable, getTermRefsWithAncestors, replaceContentTermsStatements, validateSiteTermIds } from '../../../utils/taxonomy'
import { queueContentHook } from '../../../utils/plugin-hooks'
import { queueContentPublishedPush } from '../../../utils/push-content'
import { contentItems } from '@nuxflow/db/schema'
import { PAGE_PASSWORD_MAX_LENGTH, resolvePageSettings } from '../../../utils/page-password'
import { sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { defaultProductInput, planProductSave, productInputSchema } from '../../../utils/products'
import { requireSiteId } from '../../../utils/site-context'
import { getSiteInfo } from '../../../utils/site-info'
import { checkContentDates, contentDateFields } from '../../../utils/content-dates'
import { inlineImageProblem } from '../../../utils/inline-images'
import { contentPageFields } from '../../../utils/content-seo-fields'
import { checkFieldValues, fieldDefsForType } from '../../../utils/content-type-fields'
import { duplicateContentItem } from '../../../utils/content-duplicate'

const bodySchema = z.object({
  // Set when the person kept an AI suggestion before this first save (ai-provenance.ts).
  aiAssist: aiAssistSchema.optional(),
  title: z.string().min(1).max(500),
  slug: z.string().min(1).max(500),
  typeSlug: z.string().default('page'),
  status: z.enum(['draft', 'review', 'published', 'scheduled', 'archived']).default('draft'),
  authorId: z.string().min(1).max(100).optional(),
  content: z.unknown().optional(),
  seoTitle: z.string().max(200).optional(),
  seoDescription: z.string().max(500).optional(),
  ...contentPageFields,
  settings: z.record(z.string(), z.unknown()).optional(),
  // The content type's custom fields (Admin → Content types), checked against its definitions.
  fields: z.record(
    z.string(),
    z.union([
      z.string(),
      z.number(),
      z.boolean(),
      z.array(z.string()),
      z.object({ id: z.string(), title: z.string(), path: z.string() }),
      z.array(z.record(z.string(), z.union([z.string(), z.number()]))),
    ]),
  ).nullable().optional(),
  locale: z.string().max(10).optional(),
  sourceItemId: z.string().optional(),
  ...contentDateFields,
  // Taxonomy terms to assign on creation (same rules as PUT /content/:id/terms).
  termIds: z.array(z.string()).max(200).optional(),
  // Write-only password for a password-protected page — see [id].patch.ts.
  pagePassword: z.string().max(PAGE_PASSWORD_MAX_LENGTH).optional(),
  // A product's options and variants (products.ts). Only for the `product` type.
  product: productInputSchema.optional(),
})

export default defineEventHandler(async (event) => {
  const { userId, role } = await requireRole(event, 'author')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  // Admin → Content → Duplicate: { duplicateOf: <id> } makes a draft copy instead.
  const raw = await readBody<Record<string, unknown> | null>(event)
  if (raw && typeof raw.duplicateOf === 'string') {
    return created(event, await duplicateContentItem(event, siteId, raw.duplicateOf, userId))
  }
  const { pagePassword, product: productInput, aiAssist, ...body } = await parseBody(event, bodySchema)
  assertDemoAllowsContent(event, body.content)
  body.settings = await resolvePageSettings(body.settings, null, pagePassword)

  // Only editor+ may publish/schedule directly — mirrors the identical check already
  // enforced for the MCP `update_content` tool. An `author` (the floor for content-write
  // access) is limited to draft/review, matching the review workflow those statuses exist for.
  if (body.status && !AUTHOR_SETTABLE_STATUSES.has(body.status) && !roleAtLeast(role, 'editor')) {
    forbidden('Only an editor or higher can publish, schedule, or archive content')
  }

  if (body.typeSlug === 'post') await requirePlanFeature(event, 'blog')
  if (body.typeSlug === 'event') await requirePlanFeature(event, 'events')
  if (body.sourceItemId) await requirePlanFeature(event, 'multilingual')

  const type = await getContentTypeBySlugOrThrow(db, siteId, body.typeSlug, 'Content type not found')

  // A translation's source must be an item on this same site (public page translation
  // lookups trust this link).
  if (body.sourceItemId) {
    await getContentItemOrThrow(db, siteId, body.sourceItemId, 'Source item not found', { id: true })
  }

  await assertContentSlugAvailable(db, siteId, body.slug)

  const termIds = await validateSiteTermIds(db, siteId, body.termIds ?? [])

  // Resolve default site locale
  const site = await getSiteInfo(event, siteId)
  const siteLocale = site?.locale || 'en'

  const dateCheck = await checkContentDates(db, siteId, body, { existing: null, typeSlug: type.slug, sourceItemId: body.sourceItemId, timeZone: site?.timezone || 'UTC' })
  if (dateCheck.problem !== undefined) throw validationError(dateCheck.problem)
  const imageProblem = inlineImageProblem(body)
  if (imageProblem) throw validationError(imageProblem)

  const fieldValues = body.fields ? checkFieldValues(await fieldDefsForType(db, siteId, type.id), body.fields, body.status === 'published') : null

  await assertWithinPlan(event, 'content')
  const id = ulid()
  // A product (not a translation of one, which shows its original's) gets its variants with
  // it, a single default one if the request sent none.
  const productPlan = type.slug === 'product' && !body.sourceItemId
    ? await planProductSave(event, db, siteId, id, productInput ?? defaultProductInput(ulid()))
    : null
  let authorId = userId
  if (body.authorId && body.authorId !== userId) {
    if (!roleAtLeast(role, 'editor')) {
      forbidden('Only an editor or higher can assign a different author')
    }
    const targetRole = await getUserSiteRole(db, body.authorId, siteId)
    if (!targetRole || !roleAtLeast(targetRole.role as Role, 'author')) {
      throw validationError('Selected author is not a staff member on this site')
    }
    authorId = body.authorId
  }

  const itemInsert = db.insert(contentItems).values({
    id,
    siteId,
    typeId: type.id,
    authorId,
    title: body.title,
    slug: body.slug,
    status: body.status,
    // Created already-published (e.g. via the API or MCP) — stamp the publish date the
    // same way PATCH does on a first publish; feeds, sitemaps, and JSON-LD rely on it.
    publishedAt: body.publishedAt !== undefined
      ? body.publishedAt
      : (body.status === 'published' ? sql`(datetime('now'))` : null),
    scheduledAt: body.scheduledAt || null,
    visibility: deriveVisibilityFromSettings(body.settings),
    content: body.content,
    seoTitle: body.seoTitle,
    seoDescription: body.seoDescription,
    canonicalUrl: body.canonicalUrl ?? null,
    focusKeyword: body.focusKeyword ?? null,
    metaRobots: body.metaRobots ?? null,
    excerpt: body.excerpt ?? null,
    ogImage: body.ogImage ?? null,
    allowComments: body.allowComments ?? null,
    settings: body.settings,
    fields: fieldValues,
    locale: body.locale || siteLocale,
    sourceItemId: body.sourceItemId || null,
    eventStartAt: dateCheck.dates.eventStartAt ?? null,
    eventEndAt: dateCheck.dates.eventEndAt ?? null,
    eventLocation: body.eventLocation || null,
    eventUrl: body.eventUrl || null,
    eventAllDay: body.eventAllDay || null,
    eventRsvpEnabled: body.eventRsvpEnabled || null,
    eventRsvpCapacity: body.eventRsvpCapacity ?? null,
    eventRsvpClosesAt: body.eventRsvpClosesAt || null,
    eventRsvpCloseHours: body.eventRsvpCloseHours || null,
    eventStatus: body.eventStatus && body.eventStatus !== 'scheduled' ? body.eventStatus : null,
    eventRecurrence: body.eventRecurrence ?? null,
    eventPrice: body.eventPrice ?? null,
    eventCurrency: body.eventCurrency ?? null,
    eventCancelHours: body.eventCancelHours ?? null,
    eventReminderHours: body.eventReminderHours ?? null,
    eventSecondReminderHours: body.eventSecondReminderHours ?? null,
    eventPassesAllowed: body.eventPassesAllowed ?? null,
  })

  const auditInsert = buildAuditLogInsert(event, userId, { action: auditAction('create', aiAssist), resource: 'content_item', resourceId: id, ...(aiAssist ? { after: aiAuditDetails(aiAssist) } : {}) })

  // Only the inserts — a brand-new item has no assignments to clear.
  await batchWithAudit(db, [itemInsert, ...replaceContentTermsStatements(db, id, termIds).slice(1), ...(productPlan?.statements ?? [])], auditInsert)

  if (body.status === 'published') {
    await archiveReplacedTranslations(db, siteId, { id, sourceItemId: body.sourceItemId, locale: body.locale })
  }

  // A brand-new slug can't already be cached, but the site-wide views (blog index,
  // sitemaps, feeds) and the archives of its terms that could now list it might be.
  await purgeContentCache(event, { published: body.status === 'published', slugs: [body.slug], taxonomyTerms: await getTermRefsWithAncestors(db, siteId, termIds) })

  // A password or members-only page makes its library videos private (signed links only).
  // Authors saving a draft can only flip videos they uploaded themselves.
  await makePageVideosPrivate(
    event,
    siteId,
    { content: body.content, visibility: deriveVisibilityFromSettings(body.settings) },
    roleAtLeast(role, 'editor') ? undefined : { onlyUploadedBy: userId },
  )

  // Index full TipTap/Canvas page text in FTS5 (triggers only have excerpt/SEO description).
  if (body.status === 'published' && deriveVisibilityFromSettings(body.settings) === 'public' && body.content) {
    await syncSearchIndex(db, {
      id,
      siteId,
      title: body.title,
      content: body.content,
      excerpt: body.excerpt,
      seoDescription: body.seoDescription,
      status: body.status,
      visibility: deriveVisibilityFromSettings(body.settings),
    })
  }

  waitUntil(event, upsertContentEmbedding(event, {
    contentItemId: id,
    siteId,
    title: body.title,
    excerpt: body.excerpt,
    seoDescription: body.seoDescription,
    status: body.status,
    visibility: deriveVisibilityFromSettings(body.settings),
  }))

  if (body.status === 'published' && deriveVisibilityFromSettings(body.settings) === 'public') {
    waitUntil(event, (async () => {
      const paths = await indexablePathsForItems(db, siteId, [{
        slug: body.slug,
        locale: body.locale || siteLocale,
        sourceItemId: body.sourceItemId || null,
        typeId: type.id,
      }])
      await submitToIndexNow(db, siteId, paths)
    })().catch(err => console.error('[indexnow] Content create notification failed:', err)))
  }

  queueContentHook(event, siteId, null, { status: body.status, visibility: deriveVisibilityFromSettings(body.settings) }, {
    id, typeId: type.id, title: body.title, slug: body.slug, locale: body.locale || siteLocale, sourceItemId: body.sourceItemId || null,
    publishedAt: body.status === 'published' ? new Date().toISOString() : null,
  })
  queueContentPublishedPush(event, siteId, null, { status: body.status, visibility: deriveVisibilityFromSettings(body.settings) }, {
    title: body.title, slug: body.slug, locale: body.locale || siteLocale, sourceItemId: body.sourceItemId || null,
  })

  return created(event, { id })
})

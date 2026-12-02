import { defineEventHandler, getRouterParam } from 'h3'
import { notifyReviewChange } from '../../../utils/review-notify'
import { z } from 'zod'
import { assertDemoAllowsContent } from '../../../utils/demo-mode'
import { useDb } from '../../../utils/db'
import { requireRole, roleAtLeast, AUTHOR_SETTABLE_STATUSES, assertCanEditContentItem, getUserSiteRole, type Role } from '../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../utils/audit'
import { aiAssistSchema, aiAuditDetails, auditAction } from '../../../utils/ai-provenance'
import { queueContentPublishedPush } from '../../../utils/push-content'
import { getContentItemOrThrow, deriveVisibilityFromSettings, archiveReplacedTranslations } from '../../../utils/content-queries'
import { contentItems, contentRevisions, contentTypes } from '@nuxflow/db/schema'
import { planProductSave, productInputSchema } from '../../../utils/products'
import { deleteShopFiles } from '../../../utils/shop-downloads'
import { and, eq, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { scopedById } from '../../../utils/db-helpers'
import { purgeContentCache } from '../../../utils/edge-cache'
import { makePageVideosPrivate } from '../../../utils/stream'
import { assertContentSlugAvailable, getContentTermIds, getTermRefsWithAncestors, replaceContentTermsStatements, validateSiteTermIds } from '../../../utils/taxonomy'
import { waitUntil } from '../../../utils/cf-env'
import { upsertContentEmbedding } from '../../../utils/embeddings'
import { syncSearchIndex } from '../../../utils/search'
import { contentUrlMoves, notifyIndexNow, redirectContentMoves } from '../../../utils/content-url-moves'
import { queueContentHook } from '../../../utils/plugin-hooks'
import { PAGE_PASSWORD_MAX_LENGTH, resolvePageSettings } from '../../../utils/page-password'
import type { BatchItem } from 'drizzle-orm/batch'
import { requireSiteId } from '../../../utils/site-context'
import { getSiteInfo } from '../../../utils/site-info'
import { checkContentDates, contentDateFields } from '../../../utils/content-dates'
import { inlineImageProblem } from '../../../utils/inline-images'
import { checkFieldValues, fieldDefsForType } from '../../../utils/content-type-fields'
import { contentPageFields } from '../../../utils/content-seo-fields'
import { promoteAllWaitlists, reconcileBookings } from '../../../utils/event-rsvp'
import { buildRevisionSnapshot, decideRevisionCapture } from '../../../utils/revisions'

const bodySchema = z.object({
  title: z.string().min(1).max(500).optional(),
  slug: z.string().min(1).max(500).optional(),
  status: z.enum(['draft', 'review', 'published', 'scheduled', 'archived']).optional(),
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
  sourceItemId: z.string().nullable().optional(),
  ...contentDateFields,
  // Replaces the item's whole taxonomy-term set when present (the editor sends it with
  // every save, so tagging follows the same save/autosave flow as every other field).
  termIds: z.array(z.string()).max(200).optional(),
  // A product's options and variants (products.ts), saved with the post like termIds.
  product: productInputSchema.optional(),
  // Write-only: a new password for a password-protected page (settings.access 'password').
  // Hashed into settings.passwordHash, never stored or returned as given.
  pagePassword: z.string().max(PAGE_PASSWORD_MAX_LENGTH).optional(),
  // Optional optimistic lock: client sends the version it last saw.
  // Server returns 409 if the item has since been updated by someone else.
  expectedVersion: z.number().int().positive().optional(),
  // Set when this save carries an AI suggestion the person reviewed and kept (ai-provenance.ts).
  aiAssist: aiAssistSchema.optional(),
  // 'autosave' coalesces revisions within 10 min per author; 'manual' always records a milestone.
  saveMode: z.enum(['autosave', 'manual']).optional(),
})

export default defineEventHandler(async (event) => {
  const { userId, role } = await requireRole(event, 'author')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const body = await parseBody(event, bodySchema)
  assertDemoAllowsContent(event, body.content)

  // Only editor+ may publish/schedule directly — mirrors the identical check already
  // enforced for the MCP `update_content` tool and for content creation.
  if (body.status && !AUTHOR_SETTABLE_STATUSES.has(body.status) && !roleAtLeast(role, 'editor')) {
    forbidden('Only an editor or higher can publish, schedule, or archive content')
  }

  const existing = await getContentItemOrThrow(db, siteId, id, 'Not found')
  assertCanEditContentItem(role, userId, existing)

  // Reassigning authorship is editor+ only, and the target must be a staff member on this site.
  if (body.authorId !== undefined && body.authorId !== existing.authorId) {
    if (!roleAtLeast(role, 'editor')) {
      forbidden('Only an editor or higher can change the author')
    }
    const targetRole = await getUserSiteRole(db, body.authorId, siteId)
    if (!targetRole || !roleAtLeast(targetRole.role as Role, 'author')) {
      throw validationError('Selected author is not a staff member on this site')
    }
  }

  // sourceItemId links a translation to its original — it must point at an item on this
  // same site (public page translation lookups trust this link).
  if (body.sourceItemId && body.sourceItemId !== existing.sourceItemId) {
    if (body.sourceItemId === id) throw validationError('An item cannot be a translation of itself')
    const original = await getContentItemOrThrow(db, siteId, body.sourceItemId, 'Source item not found', { id: true, sourceItemId: true, typeId: true, locale: true })
    // Linking an existing page as a translation (the editor's Languages card): one level
    // only, the same kind of item, and another language — the public language switcher and
    // /{locale}/{slug} URLs rely on all three.
    if (original.sourceItemId) throw validationError('Link it to the original page, not to another translation')
    if (original.typeId !== existing.typeId) throw validationError('A translation must be the same kind of item as its original')
    const nextLocale = body.locale ?? existing.locale
    if (nextLocale && original.locale && nextLocale === original.locale) throw validationError('Pick a different language from the original')
    const ownTranslations = await db.query.contentItems.findFirst({
      where: and(eq(contentItems.siteId, siteId), eq(contentItems.sourceItemId, id)),
      columns: { id: true },
    })
    if (ownTranslations) throw validationError('This page has translations of its own, so it can’t become a translation')
  }

  const { expectedVersion, termIds: requestedTermIds, pagePassword, product: productInput, aiAssist, saveMode, ...updateFields } = body

  const site = await getSiteInfo(event, siteId)
  const dateCheck = await checkContentDates(db, siteId, updateFields, { existing, sourceItemId: updateFields.sourceItemId, timeZone: site?.timezone || 'UTC' })
  if (dateCheck.problem !== undefined) throw validationError(dateCheck.problem)
  const imageProblem = inlineImageProblem(updateFields)
  if (imageProblem) throw validationError(imageProblem)
  Object.assign(updateFields, dateCheck.dates)

  // Required custom fields only have to be filled in to publish; a draft can be half-done.
  if (updateFields.fields !== undefined) {
    const defs = await fieldDefsForType(db, siteId, existing.typeId)
    updateFields.fields = updateFields.fields === null ? null : checkFieldValues(defs, updateFields.fields, (updateFields.status ?? existing.status) === 'published')
  }

  // The editor sends settings without the hash (GET never returns it): keep the stored
  // hash, hash a new password, or refuse a password page that has none.
  if (updateFields.settings !== undefined || pagePassword) {
    updateFields.settings = await resolvePageSettings(updateFields.settings, existing.settings as Record<string, unknown> | null, pagePassword)
  }

  // Translations inherit gating (visibility, settings.access, settings.passwordHash) from
  // their source item so rotating a password or restricting a page cannot leave an
  // ungated or old-password-protected translation behind.
  const effectiveSourceId = updateFields.sourceItemId !== undefined ? updateFields.sourceItemId : existing.sourceItemId
  let lockedSourceVisibility: 'public' | 'private' | 'members' | 'password' | undefined
  if (effectiveSourceId) {
    const sourceItem = await db.query.contentItems.findFirst({
      where: and(eq(contentItems.id, effectiveSourceId), eq(contentItems.siteId, siteId)),
      columns: { visibility: true, settings: true },
    })
    if (sourceItem) {
      lockedSourceVisibility = sourceItem.visibility as 'public' | 'private' | 'members' | 'password'
      const sourceSettings = (sourceItem.settings as Record<string, unknown> | null) ?? {}
      const baseSettings = { ...((updateFields.settings ?? existing.settings ?? {}) as Record<string, unknown>) }
      if (sourceSettings.access !== undefined) baseSettings.access = sourceSettings.access
      else delete baseSettings.access
      if (typeof sourceSettings.passwordHash === 'string') baseSettings.passwordHash = sourceSettings.passwordHash
      else delete baseSettings.passwordHash
      updateFields.settings = baseSettings
    }
  }
  if (expectedVersion !== undefined && existing.version !== expectedVersion) {
    throw conflict('Content has been modified since you last loaded it', { currentVersion: existing.version })
  }

  if (updateFields.slug !== undefined && updateFields.slug !== existing.slug) {
    await assertContentSlugAvailable(db, siteId, updateFields.slug, id)
  }

  const previousTermIds = await getContentTermIds(db, id)
  const nextTermIds = requestedTermIds !== undefined ? await validateSiteTermIds(db, siteId, requestedTermIds) : previousTermIds
  const termsChanged = requestedTermIds !== undefined
    && (nextTermIds.length !== previousTermIds.length || nextTermIds.some(t => !previousTermIds.includes(t)))

  // Only a product that isn't a translation keeps variants of its own.
  const isProduct = productInput !== undefined && !existing.sourceItemId
    && (await db.query.contentTypes.findFirst({ where: and(eq(contentTypes.id, existing.typeId), eq(contentTypes.siteId, siteId)), columns: { slug: true } }))?.slug === 'product'
  const productPlan = isProduct ? await planProductSave(event, db, siteId, id, productInput) : null
  const productChanged = productPlan?.changed ?? false

  const nextVersion = existing.version + 1

  // `settings.access` (the editor's "Content access" control) is the source of truth for
  // gating; `visibility` is what the public gate actually checks, so keep it derived from
  // settings on every write that touches settings — never left stale at its 'public' default.
  const visibility = lockedSourceVisibility
    ?? (updateFields.settings !== undefined
      ? deriveVisibilityFromSettings(updateFields.settings)
      : undefined)

  // A save that changes nothing (the editor sends the whole form on every autosave) ends
  // here: no write, no version bump, and above all no cache purge — on a published item
  // purgeContentCache() starts a new cache version for the whole site, so every page of it
  // would be rendered from scratch again for nothing.
  const changedFields = new Set((Object.keys(updateFields) as (keyof typeof updateFields)[])
    .filter(key => updateFields[key] !== undefined && !sameStoredValue(updateFields[key], existing[key])))
  const visibilityChanged = visibility !== undefined && visibility !== existing.visibility
  if (changedFields.size === 0 && !termsChanged && !visibilityChanged && !productChanged) {
    return { id, version: existing.version }
  }

  const titleChanged = updateFields.title !== undefined && updateFields.title !== existing.title
  const contentChanged = updateFields.content !== undefined
    && JSON.stringify(updateFields.content) !== JSON.stringify(existing.content)
  const metadataChanged = termsChanged
    || ['excerpt', 'seoTitle', 'seoDescription', 'ogImage', 'canonicalUrl', 'focusKeyword', 'metaRobots', 'settings', 'fields']
      .some(key => changedFields.has(key as keyof typeof updateFields))

  const revisionPlan = await decideRevisionCapture(db, {
    itemId: id,
    authorId: userId,
    saveMode: saveMode ?? 'manual',
    previousStatus: existing.status,
    nextStatus: updateFields.status ?? existing.status,
    titleOrContentChanged: titleChanged || contentChanged,
    metadataChanged,
  })

  const nextStatusForPreview = updateFields.status ?? existing.status
  const shouldClearPreview = Boolean(
    pagePassword
    || visibilityChanged
    || (nextStatusForPreview !== existing.status && (nextStatusForPreview === 'published' || nextStatusForPreview === 'archived')),
  )

  const itemUpdate = db.update(contentItems)
    .set({
      ...updateFields,
      ...(visibility !== undefined ? { visibility } : {}),
      ...(shouldClearPreview ? { previewToken: null, previewTokenExpiresAt: null } : {}),
      version: nextVersion,
      updatedAt: sql`(datetime('now'))`,
      publishedAt: updateFields.publishedAt !== undefined
        ? updateFields.publishedAt
        : (updateFields.status === 'published' && !existing.publishedAt
            ? sql`(datetime('now'))`
            : existing.publishedAt),
    })
    .where(scopedById(contentItems.id, id, contentItems.siteId, siteId))

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: auditAction('update', aiAssist),
    resource: 'content_item',
    resourceId: id,
    before: redactSensitiveItemFields(existing),
    after: redactSensitiveItemFields({ ...updateFields, ...aiAuditDetails(aiAssist), ...(termsChanged ? { termIds: nextTermIds } : {}), ...(productChanged ? { product: productInput } : {}) }),
  })

  // One D1 round trip instead of three — none of these writes depend on
  // each other's result, only on `existing`, which is already loaded above.
  const writes: [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]] = revisionPlan.capture
    ? [db.insert(contentRevisions).values({
        id: ulid(),
        itemId: id,
        authorId: userId,
        title: existing.title,
        content: existing.content,
        summary: revisionPlan.summary,
        kind: revisionPlan.kind,
        snapshot: buildRevisionSnapshot(existing, previousTermIds),
      }), itemUpdate]
    : [itemUpdate]
  if (termsChanged) writes.push(...replaceContentTermsStatements(db, id, nextTermIds))
  if (productChanged) writes.push(...productPlan!.statements)
  await batchWithAudit(db, writes, auditInsert)
  if (productPlan?.filesToDelete.length) await deleteShopFiles(event, productPlan.filesToDelete)

  // When an original page's gating or password changes, propagate visibility, access,
  // and passwordHash to all its translations so password rotation and gating apply uniformly.
  const accessChanged = visibilityChanged || Boolean(pagePassword) || (
    updateFields.settings !== undefined
    && (updateFields.settings as Record<string, unknown>).access !== (existing.settings as Record<string, unknown> | null)?.access
  )
  if (!effectiveSourceId && accessChanged) {
    const nextSettings = (updateFields.settings ?? existing.settings ?? {}) as Record<string, unknown>
    const nextVis = visibility ?? existing.visibility
    const translations = await db.query.contentItems.findMany({
      where: and(eq(contentItems.siteId, siteId), eq(contentItems.sourceItemId, id)),
      columns: { id: true, title: true, content: true, excerpt: true, seoDescription: true, status: true, settings: true },
    })
    for (const tr of translations) {
      const trSettings = { ...((tr.settings as Record<string, unknown> | null) ?? {}) }
      if (nextSettings.access !== undefined) trSettings.access = nextSettings.access
      else delete trSettings.access
      if (typeof nextSettings.passwordHash === 'string') trSettings.passwordHash = nextSettings.passwordHash
      else delete trSettings.passwordHash
      await db.update(contentItems)
        .set({
          visibility: nextVis,
          settings: trSettings,
          previewToken: null,
          previewTokenExpiresAt: null,
          updatedAt: sql`(datetime('now'))`,
        })
        .where(scopedById(contentItems.id, tr.id, contentItems.siteId, siteId))
      await syncSearchIndex(db, {
        id: tr.id,
        siteId,
        title: tr.title,
        content: tr.content,
        excerpt: tr.excerpt,
        seoDescription: tr.seoDescription,
        status: tr.status,
        visibility: nextVis,
      })
      waitUntil(event, upsertContentEmbedding(event, {
        contentItemId: tr.id,
        siteId,
        title: tr.title,
        excerpt: tr.excerpt,
        seoDescription: tr.seoDescription,
        status: tr.status,
        visibility: nextVis,
      }))
    }
  }

  // Publishing a translation retires any other live one in its language (an AI
  // re-translation of a live page is a separate draft until this moment).
  if ((updateFields.status ?? existing.status) === 'published') {
    await archiveReplacedTranslations(db, siteId, {
      id,
      sourceItemId: updateFields.sourceItemId !== undefined ? updateFields.sourceItemId : existing.sourceItemId,
      locale: updateFields.locale ?? existing.locale,
    })
  }

  // Public URL bookkeeping. A translation is served at /{locale}/{source slug}, and a
  // source item's slug change moves every one of its translations' URLs with it.
  const nextItem = {
    slug: updateFields.slug ?? existing.slug,
    locale: updateFields.locale ?? existing.locale,
    sourceItemId: updateFields.sourceItemId !== undefined ? updateFields.sourceItemId : existing.sourceItemId,
  }
  const { oldPath, newPath, moves } = await contentUrlMoves(db, siteId, existing, nextItem)
  await redirectContentMoves(db, siteId, existing.status === 'published', moves)

  // Old and new terms (plus their parents, whose archives roll sub-terms up) — any of
  // those archives can list this item differently after this edit.
  const termRefs = await getTermRefsWithAncestors(db, siteId, [...new Set([...previousTermIds, ...nextTermIds])])
  await purgeContentCache(event, {
    published: existing.status === 'published' || (updateFields.status ?? existing.status) === 'published',
    slugs: [existing.slug, updateFields.slug].filter((s): s is string => Boolean(s)),
    taxonomyTerms: termRefs,
    extraPaths: [oldPath, newPath, ...moves.flatMap(m => [m.from, m.to])],
  })

  const nextStatus = updateFields.status ?? existing.status
  const nextVisibility = visibility ?? existing.visibility
  notifyIndexNow(event, db, siteId, existing, {
    ...nextItem,
    id,
    typeId: existing.typeId,
    status: nextStatus,
    visibility: nextVisibility,
    metaRobots: updateFields.metaRobots !== undefined ? updateFields.metaRobots : existing.metaRobots,
  }, { newPath, moves })

  // Keep full TipTap/Canvas body text synced in FTS5 whenever any searchable field changes.
  if (contentChanged || titleChanged || visibilityChanged || changedFields.has('status') || changedFields.has('excerpt') || changedFields.has('seoDescription')) {
    await syncSearchIndex(db, {
      id,
      siteId,
      title: updateFields.title ?? existing.title,
      content: updateFields.content !== undefined ? updateFields.content : existing.content,
      excerpt: updateFields.excerpt !== undefined ? updateFields.excerpt : existing.excerpt,
      seoDescription: updateFields.seoDescription ?? existing.seoDescription,
      status: nextStatus,
      visibility: nextVisibility,
    })
  }

  // Re-embed with the fully-merged state (fields not touched by this PATCH keep their
  // existing value) — not just updateFields, which would otherwise treat every untouched
  // field as blank and silently regress a previously-good embedding. Only when something
  // the embedding depends on changed: each one is a Workers AI call plus a Vectorize write,
  // and most autosaves only touch the body.
  const embeddingInputChanged = visibilityChanged
    || ['title', 'excerpt', 'seoDescription', 'status'].some(key => changedFields.has(key as keyof typeof updateFields))
  if (embeddingInputChanged) waitUntil(event, upsertContentEmbedding(event, {
    contentItemId: id,
    siteId,
    title: updateFields.title ?? existing.title,
    excerpt: updateFields.excerpt !== undefined ? updateFields.excerpt : existing.excerpt,
    seoDescription: updateFields.seoDescription ?? existing.seoDescription,
    status: updateFields.status ?? existing.status,
    visibility: visibility !== undefined ? visibility : existing.visibility,
  }))

  // A password or members-only page makes its library videos private (signed links only),
  // or a forwarded video address would get round the page's gate.
  if (contentChanged || visibilityChanged) {
    await makePageVideosPrivate(
      event,
      siteId,
      { content: updateFields.content !== undefined ? updateFields.content : existing.content, visibility: nextVisibility },
      roleAtLeast(role, 'editor') ? undefined : { onlyUploadedBy: userId },
    )
  }

  // More places (or RSVPs switched on) can let people in off the waitlist.
  if (changedFields.has('eventRsvpCapacity') || changedFields.has('eventRsvpEnabled')) {
    waitUntil(event, promoteAllWaitlists(event, id).catch(err => console.error('[event-rsvp] Waitlist update failed:', err)))
  }

  // New dates or a new place: bookings follow, people are told, and anyone whose date no
  // longer exists gets what they paid back.
  const timesChanged = ['eventStartAt', 'eventEndAt', 'eventAllDay', 'eventRecurrence'].some(key => changedFields.has(key as keyof typeof updateFields))
  const placeChanged = changedFields.has('eventLocation')
  if (timesChanged || placeChanged) {
    waitUntil(event, reconcileBookings(event, id, { timesChanged, placeChanged }).catch(err => console.error('[event-rsvp] Updating bookings failed:', err)))
  }

  // Plugins granted content hooks hear about public items going live, changing, or leaving.
  // Sent for review, or out of review by an editor: the people waiting on it hear.
  waitUntil(event, notifyReviewChange(event, siteId, existing, { id, title: updateFields.title ?? existing.title, status: nextStatus, authorId: existing.authorId }, userId))
  queueContentHook(event, siteId, existing, { status: nextStatus, visibility: nextVisibility }, {
    id,
    typeId: existing.typeId,
    title: updateFields.title ?? existing.title,
    slug: nextItem.slug,
    locale: nextItem.locale,
    sourceItemId: nextItem.sourceItemId,
    publishedAt: existing.publishedAt ?? (nextStatus === 'published' ? new Date().toISOString() : null),
  })

  queueContentPublishedPush(event, siteId, existing, { status: nextStatus, visibility: nextVisibility }, {
    title: updateFields.title ?? existing.title,
    ...nextItem,
  })

  return { id, version: nextVersion }
})

// Compares a submitted field with its stored value: null and undefined are the same
// "unset", and JSON columns (content, settings) compare by their serialized form.
function sameStoredValue(next: unknown, stored: unknown): boolean {
  if (next == null || stored == null) return next == null && stored == null
  if (typeof next === 'object' || typeof stored === 'object') return JSON.stringify(next) === JSON.stringify(stored)
  return next === stored
}

function redactSensitiveItemFields<T extends Record<string, unknown>>(obj: T): T {
  const copy: Record<string, unknown> = { ...obj }
  if ('previewToken' in copy) copy.previewToken = copy.previewToken ? '[redacted]' : null
  if (copy.settings && typeof copy.settings === 'object') {
    const s = { ...(copy.settings as Record<string, unknown>) }
    if ('passwordHash' in s) s.passwordHash = '[redacted]'
    copy.settings = s
  }
  return copy as T
}

import { defineEventHandler, getRouterParam } from 'h3'
import { afterContentWrite } from '../../../utils/content-after-write'
import { z } from 'zod'
import { assertDemoAllowsContent } from '../../../utils/demo-mode'
import { useDb } from '../../../utils/db'
import { restoreFromTrash } from '../../../utils/content-trash'
import { INTERNAL_NOTE_MAX, saveInternalNote } from '../../../utils/content-internal-note'
import { requireRole, roleAtLeast, AUTHOR_SETTABLE_STATUSES, assertCanEditContentItem, getUserSiteRole, type Role } from '../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit, writeAuditLog } from '../../../utils/audit'
import { aiAssistSchema, aiAuditDetails, auditAction } from '../../../utils/ai-provenance'
import { getContentItemOrThrow, deriveVisibilityFromSettings, getContentItem } from '../../../utils/content-queries'
import { contentItems, contentRevisions, contentTypes } from '@nuxflow/db/schema'
import { planProductSave, productInputSchema } from '../../../utils/products'
import { deleteShopFiles } from '../../../utils/shop-downloads'
import { and, eq, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { scopedById } from '../../../utils/db-helpers'
import { assertContentSlugAvailable, getContentTermIds, replaceContentTermsStatements, validateSiteTermIds } from '../../../utils/taxonomy'
import { waitUntil } from '../../../utils/cf-env'
import { upsertContentEmbedding } from '../../../utils/embeddings'
import { syncSearchIndex } from '../../../utils/search'
import { PAGE_PASSWORD_MAX_LENGTH, resolvePageSettings } from '../../../utils/page-password'
import type { BatchItem } from 'drizzle-orm/batch'
import { requireSiteId } from '../../../utils/site-context'
import { getSiteInfo } from '../../../utils/site-info'
import { checkContentDates, contentDateFields, sameInstant } from '../../../utils/content-dates'
import { inlineImageProblem } from '../../../utils/inline-images'
import { checkFieldValues, fieldDefsForType } from '../../../utils/content-type-fields'
import { contentPageFields } from '../../../utils/content-seo-fields'
import { promoteAllWaitlists } from '../../../utils/event-rsvp/seats'
import { reconcileBookings } from '../../../utils/event-rsvp/organiser'
import { buildRevisionSnapshot, decideRevisionCapture } from '../../../utils/revisions'
import { deleteContentDraftStatement, draftDataFromBody, getContentDraft, saveContentDraft } from '../../../utils/content-drafts'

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
  // Working copy of a published item (content-drafts.ts, MYSTUFF/plan/21). 'draft' keeps
  // this save off the live page; applyDraft (Update) saves the working copy with this
  // request on top and removes it; discardDraft removes it and changes nothing else.
  target: z.enum(['live', 'draft']).optional(),
  applyDraft: z.boolean().optional(),
  discardDraft: z.boolean().optional(),
  // The draft version the editor last saw, so two tabs can't overwrite each other's work.
  expectedDraftVersion: z.number().int().positive().optional(),
  // Brings an item back from the Trash as a draft (content-trash.ts); nothing else changes.
  restore: z.literal(true).optional(),
  // The team's internal note (content-internal-note.ts). Sent on its own; nothing else changes
  // and `version` isn't bumped. null or blank clears it.
  internalNote: z.string().max(INTERNAL_NOTE_MAX).nullable().optional(),
})

export default defineEventHandler(async (event) => {
  const { userId, role } = await requireRole(event, 'author')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  let body = await parseBody(event, bodySchema)
  assertDemoAllowsContent(event, body.content)

  // Only editor+ may publish/schedule directly — mirrors the identical check already
  // enforced for the MCP `update_content` tool and for content creation.
  if (body.status && !AUTHOR_SETTABLE_STATUSES.has(body.status) && !roleAtLeast(role, 'editor')) {
    forbidden('Only an editor or higher can publish, schedule, or archive content')
  }

  const existing = await getContentItemOrThrow(db, siteId, id, 'Not found')
  if (body.unpublishAt !== undefined && !sameInstant(body.unpublishAt, existing.unpublishAt) && !roleAtLeast(role, 'editor')) {
    forbidden('Only an editor or higher can set a take-down date')
  }

  // ── The Trash ───────────────────────────────────────────────────────────────
  // Restoring is editor+, like moving to the Trash (DELETE).
  if (body.restore) {
    if (!roleAtLeast(role, 'editor')) forbidden('Only an editor or higher can restore content from the Trash')
    const restored = await restoreFromTrash(event, db, siteId, id, userId)
    const after = await getContentItemOrThrow(db, siteId, id, 'Not found', { version: true })
    return { id, version: after.version, status: 'draft' as const, ...restored }
  }
  if (existing.status === 'trashed') conflict('This is in the Trash. Restore it first to change it.', { code: 'trashed' })
  // ── Internal note ───────────────────────────────────────────────────────────
  // Its own rule (an author may note their own item at any status), so before the edit check.
  if (body.internalNote !== undefined) {
    const internalNote = await saveInternalNote(event, db, siteId, existing, userId, role, body.internalNote)
    return { id, version: existing.version, internalNote }
  }
  assertCanEditContentItem(role, userId, existing)

  // ── Working copy of a live page ─────────────────────────────────────────────
  if (body.discardDraft) {
    const draft = await getContentDraft(db, siteId, id)
    if (draft) {
      await batchWithAudit(db, [deleteContentDraftStatement(db, siteId, id)], buildAuditLogInsert(event, userId, {
        action: 'discard_draft', resource: 'content_item', resourceId: id,
      }))
    }
    return { id, version: existing.version, draft: null }
  }
  const leavesPublished = existing.status === 'published' && body.status !== undefined && body.status !== 'published'
  if (body.target === 'draft' && existing.status === 'published' && !leavesPublished && !body.applyDraft) {
    const imageProblem = inlineImageProblem(body)
    if (imageProblem) throw validationError(imageProblem)
    const saved = await saveContentDraft(db, {
      siteId,
      itemId: id,
      authorId: userId,
      data: draftDataFromBody(body),
      liveVersion: body.expectedVersion ?? existing.version,
      expectedDraftVersion: body.expectedDraftVersion,
    })
    if (!saved.ok) {
      throw conflict('These changes were saved somewhere else since you last loaded them', { code: 'draft_conflict', currentDraftVersion: saved.currentVersion })
    }
    // Saved every 10 s while typing, so only the first save of a working copy is audited;
    // Update is audited as the page update it is.
    if (saved.created) {
      await writeAuditLog(event, userId, { action: 'start_draft', resource: 'content_item', resourceId: id })
    }
    return { id, version: existing.version, draft: { version: saved.version, updatedAt: saved.updatedAt } }
  }
  // Update, or taking a page off the site: the working copy is saved for real, with this
  // request's own fields on top, and then removed (decision 4 in plan 21).
  const draft = body.applyDraft || leavesPublished ? await getContentDraft(db, siteId, id) : null
  if (draft) body = { ...draft.data, ...stripUndefined(body) } as typeof body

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

  const { expectedVersion, termIds: requestedTermIds, pagePassword, product: productInput, aiAssist, saveMode, target: _target, applyDraft: _applyDraft, discardDraft: _discardDraft, expectedDraftVersion: _expectedDraftVersion, restore: _restore, internalNote: _internalNote, ...updateFields } = body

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
    if (draft) await db.batch([deleteContentDraftStatement(db, siteId, id)])
    return { id, version: existing.version, ...(draft ? { draft: null } : {}) }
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
  if (draft) writes.push(deleteContentDraftStatement(db, siteId, id))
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

  // Read back so the follow-up compares stored rows (server-set columns included).
  const updated = await getContentItem(db, siteId, id)
  await afterContentWrite(event, db, siteId, existing, updated ?? null, {
    actorUserId: userId,
    // Old and new terms: any of those archives can list this item differently now.
    termIds: [...previousTermIds, ...nextTermIds],
    videosOnlyUploadedBy: roleAtLeast(role, 'editor') ? undefined : userId,
  })

  // More places (or RSVPs switched on) can let people in off the waitlist.
  // A new room can mean more places too (its capacity caps the event's).
  if (changedFields.has('eventRsvpCapacity') || changedFields.has('eventRsvpEnabled') || changedFields.has('eventRoomId') || changedFields.has('eventRecurrence')) {
    waitUntil(event, promoteAllWaitlists(event, id).catch(err => console.error('[event-rsvp] Waitlist update failed:', err)))
  }

  // New dates or a new place: bookings follow, people are told, and anyone whose date no
  // longer exists gets what they paid back.
  const timesChanged = ['eventStartAt', 'eventEndAt', 'eventAllDay', 'eventRecurrence'].some(key => changedFields.has(key as keyof typeof updateFields))
  const placeChanged = changedFields.has('eventLocation') || changedFields.has('eventRoomId')
  if (timesChanged || placeChanged) {
    const previousRecurrence = changedFields.has('eventRecurrence') ? existing.eventRecurrence ?? null : undefined
    waitUntil(event, reconcileBookings(event, id, { timesChanged, placeChanged, previousRecurrence }).catch(err => console.error('[event-rsvp] Updating bookings failed:', err)))
  }

  return { id, version: nextVersion, ...(draft ? { draft: null } : {}) }
})

function stripUndefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>
}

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

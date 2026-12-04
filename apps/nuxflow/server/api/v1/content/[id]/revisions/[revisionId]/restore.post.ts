import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import type { BatchItem } from 'drizzle-orm/batch'
import { contentRevisions, contentItems, taxonomies, taxonomyTerms } from '@nuxflow/db/schema'
import { useDb } from '../../../../../../utils/db'
import { requireRole } from '../../../../../../utils/permissions'
import { parseBody } from '../../../../../../utils/validate'
import { buildAuditLogInsert, batchWithAudit, writeAuditLog } from '../../../../../../utils/audit'
import { getContentItemOrThrow, deriveVisibilityFromSettings } from '../../../../../../utils/content-queries'
import { scopedById } from '../../../../../../utils/db-helpers'
import { makePageVideosPrivate } from '../../../../../../utils/stream'
import { queueContentHook } from '../../../../../../utils/plugin-hooks'
import { requireSiteId } from '../../../../../../utils/site-context'
import { getContentTermIds, replaceContentTermsStatements } from '../../../../../../utils/taxonomy'
import { buildRevisionSnapshot } from '../../../../../../utils/revisions'
import { syncSearchIndex } from '../../../../../../utils/search'
import { getContentDraft, saveContentDraft } from '../../../../../../utils/content-drafts'

const bodySchema = z.object({
  /** 'full' restores title, body, SEO, excerpt, settings, custom fields & tags; 'content' restores title & body only. */
  scope: z.enum(['full', 'content']).default('full'),
}).optional()

/**
 * Restores an earlier revision. On a live page it goes into the page's working copy
 * (content-drafts.ts), so nothing changes on the site until Update — which then does the
 * cache purge, search, IndexNow and hooks a save does. Otherwise it always snapshots the
 * current version first (`kind: 'restore'`) so a restore is itself reversible. Supports restoring either the full snapshot (SEO, excerpt,
 * settings, custom fields, and tags) or title & body only.
 */
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const revisionId = getRouterParam(event, 'revisionId')!

  // A bad scope is a validation error, never a silent fall-back to 'full' (the most destructive option).
  const scope = (await parseBody(event, bodySchema))?.scope ?? 'full'

  const existing = await getContentItemOrThrow(db, siteId, id, 'Content item not found')

  const revision = await db.query.contentRevisions.findFirst({
    where: and(eq(contentRevisions.id, revisionId), eq(contentRevisions.itemId, id)),
  })
  if (!revision) throw notFound('Revision not found')

  const currentTermIds = await getContentTermIds(db, id)
  const snap = scope === 'full' ? revision.snapshot : null

  const updateFields: Record<string, unknown> = {
    title: revision.title,
    content: revision.content,
  }

  let restoredTermIds: string[] | null = null
  if (snap) {
    if (snap.excerpt !== undefined) updateFields.excerpt = snap.excerpt
    if (snap.seoTitle !== undefined) updateFields.seoTitle = snap.seoTitle
    if (snap.seoDescription !== undefined) updateFields.seoDescription = snap.seoDescription
    if (snap.ogImage !== undefined) updateFields.ogImage = snap.ogImage
    if (snap.canonicalUrl !== undefined) updateFields.canonicalUrl = snap.canonicalUrl
    if (snap.focusKeyword !== undefined) updateFields.focusKeyword = snap.focusKeyword
    if (snap.metaRobots !== undefined) updateFields.metaRobots = snap.metaRobots
    if (snap.fields !== undefined) updateFields.fields = snap.fields
    if (snap.settings !== undefined) {
      // Preserve any existing passwordHash so restoring doesn't lock out or weaken a password page.
      const existingHash = (existing.settings as Record<string, unknown> | null)?.passwordHash
      const mergedSettings = snap.settings ? { ...snap.settings } : {}
      if (mergedSettings.access === 'password' && existingHash) {
        mergedSettings.passwordHash = existingHash
      }
      updateFields.settings = Object.keys(mergedSettings).length > 0 ? mergedSettings : null
      updateFields.visibility = deriveVisibilityFromSettings(mergedSettings)
    }
    if (Array.isArray(snap.termIds)) {
      if (snap.termIds.length === 0) {
        restoredTermIds = []
      } else {
        // Only re-attach terms that still exist on this site (deleted terms are skipped gracefully).
        const validRows = await db.select({ id: taxonomyTerms.id })
          .from(taxonomyTerms)
          .innerJoin(taxonomies, and(eq(taxonomies.id, taxonomyTerms.taxonomyId), eq(taxonomies.siteId, siteId)))
          .where(inArray(taxonomyTerms.id, snap.termIds))
        restoredTermIds = validRows.map(r => r.id)
      }
    }
  }

  // A live page: the old version goes into its working copy, to be checked (and previewed)
  // before Update puts it on the site — restoring used to change the live page at once.
  if (existing.status === 'published') {
    const draft = await getContentDraft(db, siteId, id)
    const { visibility: _visibility, ...draftFields } = updateFields
    if (draftFields.settings !== undefined) {
      const { passwordHash: _hash, ...settings } = (draftFields.settings ?? {}) as Record<string, unknown>
      draftFields.settings = settings
    }
    const saved = await saveContentDraft(db, {
      siteId,
      itemId: id,
      authorId: userId,
      data: { ...(draft?.data ?? {}), ...draftFields, ...(restoredTermIds !== null ? { termIds: restoredTermIds } : {}) },
      liveVersion: existing.version,
    })
    if (!saved.ok) throw conflict('These changes were saved somewhere else just now. Try again.')
    await writeAuditLog(event, userId, { action: 'restore', resource: 'content_revision', resourceId: revisionId, after: { scope, toWorkingCopy: true } })
    return { success: true, version: existing.version, scope, toWorkingCopy: true }
  }

  const nextVersion = existing.version + 1
  const currentSnapshot = buildRevisionSnapshot(existing, currentTermIds)

  // No-op when the revision already matches the current item (title, body, and any
  // snapshot fields being restored) — avoids bumping version or inserting an empty restore row.
  const sameTitleAndContent = revision.title === existing.title
    && JSON.stringify(revision.content) === JSON.stringify(existing.content)
  const sameSnapshot = !snap || JSON.stringify(snap) === JSON.stringify(currentSnapshot)
  if (sameTitleAndContent && sameSnapshot) {
    return { success: true, version: existing.version, scope }
  }
  const snapshotInsert = db.insert(contentRevisions).values({
    id: ulid(),
    itemId: id,
    authorId: userId,
    title: existing.title,
    content: existing.content,
    summary: 'Before restoring an earlier version',
    kind: 'restore',
    snapshot: currentSnapshot,
  })
  const itemUpdate = db.update(contentItems)
    .set({ ...updateFields, version: nextVersion, updatedAt: sql`(datetime('now'))` })
    .where(scopedById(contentItems.id, id, contentItems.siteId, siteId))

  const writes: [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]] = [snapshotInsert, itemUpdate]
  if (restoredTermIds !== null) {
    writes.push(...replaceContentTermsStatements(db, id, restoredTermIds))
  }

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'restore',
    resource: 'content_revision',
    resourceId: revisionId,
    after: { scope },
  })
  await batchWithAudit(db, writes, auditInsert)

  const nextVisibility = (updateFields.visibility as string | undefined) ?? existing.visibility
  const nextExcerpt = (updateFields.excerpt as string | null | undefined) !== undefined ? (updateFields.excerpt as string | null) : existing.excerpt
  const nextSeoDescription = (updateFields.seoDescription as string | null | undefined) !== undefined ? (updateFields.seoDescription as string | null) : existing.seoDescription

  await syncSearchIndex(db, {
    id,
    siteId,
    title: revision.title,
    content: revision.content,
    excerpt: nextExcerpt,
    seoDescription: nextSeoDescription,
    status: existing.status,
    visibility: nextVisibility,
  })

  await makePageVideosPrivate(event, siteId, { content: revision.content, visibility: nextVisibility })

  const state = { status: existing.status, visibility: nextVisibility }
  queueContentHook(event, siteId, { status: existing.status, visibility: existing.visibility }, state, {
    id,
    typeId: existing.typeId,
    title: revision.title,
    slug: existing.slug,
    locale: existing.locale,
    sourceItemId: existing.sourceItemId,
    publishedAt: existing.publishedAt,
  })

  return { success: true, version: nextVersion, scope }
})

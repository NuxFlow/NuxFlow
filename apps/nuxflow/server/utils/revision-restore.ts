import type { H3Event } from 'h3'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import type { BatchItem } from 'drizzle-orm/batch'
import { contentRevisions, contentItems, taxonomies, taxonomyTerms } from '@nuxflow/db/schema'
import type { Db } from './db'
import { buildAuditLogInsert, batchWithAudit, writeAuditLog } from './audit'
import { getContentItemOrThrow, deriveVisibilityFromSettings } from './content-queries'
import { assertNotTrashed } from './content-trash'
import { scopedById } from './db-helpers'
import { makePageVideosPrivate } from './stream'
import { queueContentHook } from './plugin-hooks'
import { getContentTermIds, replaceContentTermsStatements } from './taxonomy'
import { buildRevisionSnapshot } from './revisions'
import { syncSearchIndex } from './search'
import { getContentDraft, saveContentDraft } from './content-drafts'
import { auditAction, aiAuditDetails, type AiAssist } from './ai-provenance'
import { conflict, notFound } from './response'

export type RevisionRestoreScope = 'full' | 'content'

export interface RevisionRestoreResult {
  success: true
  version: number
  scope: RevisionRestoreScope
  /** True when it went into a live page's working copy (nothing changed on the site). */
  toWorkingCopy?: true
  /** True when the revision already matched the item, so nothing was written. */
  unchanged?: true
}

/**
 * Restores an earlier revision (the editor's Revisions panel, and MCP `restore_revision`).
 * On a live page it goes into the page's working copy (content-drafts.ts), so nothing
 * changes on the site until Update — which then does the cache purge, search, IndexNow and
 * hooks a save does. Otherwise it always snapshots the current version first
 * (`kind: 'restore'`) so a restore is itself reversible. `full` also restores SEO, excerpt,
 * settings, custom fields and tags; `content` only the title and body. `aiAssist` marks an
 * agent's restore (audit, and the working copy, so the person's Update is AI-assisted too).
 */
export async function restoreContentRevision(event: H3Event, db: Db, input: {
  siteId: string
  itemId: string
  revisionId: string
  userId: string
  scope: RevisionRestoreScope
  aiAssist?: AiAssist
}): Promise<RevisionRestoreResult> {
  const { siteId, userId, scope, revisionId } = input
  const id = input.itemId
  const existing = await getContentItemOrThrow(db, siteId, id, 'Content item not found')
  assertNotTrashed(existing)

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
      data: { ...(draft?.data ?? {}), ...draftFields, ...(restoredTermIds !== null ? { termIds: restoredTermIds } : {}), ...(input.aiAssist ? { aiAssist: input.aiAssist } : {}) },
      liveVersion: existing.version,
    })
    if (!saved.ok) throw conflict('These changes were saved somewhere else just now. Try again.')
    await writeAuditLog(event, userId, { action: auditAction('restore', input.aiAssist), resource: 'content_revision', resourceId: revisionId, after: { itemId: id, scope, toWorkingCopy: true, ...aiAuditDetails(input.aiAssist) } })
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
    return { success: true, version: existing.version, scope, unchanged: true }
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
    action: auditAction('restore', input.aiAssist),
    resource: 'content_revision',
    resourceId: revisionId,
    after: { itemId: id, scope, ...aiAuditDetails(input.aiAssist) },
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
}

import { defineEventHandler, getRouterParam } from 'h3'
import { and, eq } from 'drizzle-orm'
import { contentRevisions, users, type RevisionKind } from '@nuxflow/db/schema'
import { useDb } from '../../../../../../utils/db'
import { requireAuth, roleAtLeast } from '../../../../../../utils/permissions'
import { getContentItemOrThrow } from '../../../../../../utils/content-queries'
import { requireSiteId } from '../../../../../../utils/site-context'
import { getContentTermIds } from '../../../../../../utils/taxonomy'
import { buildRevisionSnapshot, resolveTermNames } from '../../../../../../utils/revisions'
import type { RevisionDetail } from '../../../../../../../shared/lib/editor-types'

/**
 * Returns one full revision (body + metadata snapshot + author info) alongside the item's
 * current state so the editor's Preview & Diff modal can compare them side by side.
 */
export default defineEventHandler(async (event) => {
  const { role } = await requireAuth(event)
  const includeEmail = roleAtLeast(role, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const revisionId = getRouterParam(event, 'revisionId')!

  const existing = await getContentItemOrThrow(db, siteId, id, 'Not found')

  const [revRow] = await db
    .select({
      id: contentRevisions.id,
      title: contentRevisions.title,
      content: contentRevisions.content,
      summary: contentRevisions.summary,
      kind: contentRevisions.kind,
      snapshot: contentRevisions.snapshot,
      createdAt: contentRevisions.createdAt,
      authorId: contentRevisions.authorId,
      authorName: users.name,
      authorEmail: users.email,
    })
    .from(contentRevisions)
    .leftJoin(users, eq(contentRevisions.authorId, users.id))
    .where(and(eq(contentRevisions.id, revisionId), eq(contentRevisions.itemId, id)))
    .limit(1)

  if (!revRow) throw notFound('Revision not found')

  const currentTermIds = await getContentTermIds(db, id)
  const currentSnapshot = buildRevisionSnapshot(existing, currentTermIds)
  const [termNames, currentTermNames] = await Promise.all([
    resolveTermNames(db, siteId, revRow.snapshot?.termIds),
    resolveTermNames(db, siteId, currentTermIds),
  ])

  const detail: RevisionDetail = {
    id: revRow.id,
    title: revRow.title,
    summary: revRow.summary,
    kind: (revRow.kind ?? 'milestone') as RevisionKind,
    hasSnapshot: Boolean(revRow.snapshot),
    createdAt: revRow.createdAt,
    authorId: revRow.authorId,
    authorName: revRow.authorName ?? null,
    authorEmail: includeEmail ? (revRow.authorEmail ?? null) : null,
    content: revRow.content,
    snapshot: revRow.snapshot ?? null,
    termNames,
    current: {
      title: existing.title,
      content: existing.content,
      snapshot: currentSnapshot,
      termNames: currentTermNames,
    },
  }

  return detail
})

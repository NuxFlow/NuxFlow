import { defineEventHandler, getRouterParam } from 'h3'
import { desc, eq, sql } from 'drizzle-orm'
import { contentRevisions, users, type RevisionKind } from '@nuxflow/db/schema'
import { useDb } from '../../../../utils/db'
import { requireAuth, roleAtLeast } from '../../../../utils/permissions'
import { getContentItemOrThrow } from '../../../../utils/content-queries'
import { requireSiteId } from '../../../../utils/site-context'
import type { RevisionSummary } from '../../../../../shared/lib/editor-types'

// Cap the response so the revision history panel never transfers an unbounded list.
const MAX_REVISIONS_RETURNED = 50

export default defineEventHandler(async (event) => {
  const { role } = await requireAuth(event)
  const includeEmail = roleAtLeast(role, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  await getContentItemOrThrow(db, siteId, id, 'Not found', { id: true })

  const rows = await db
    .select({
      id: contentRevisions.id,
      title: contentRevisions.title,
      summary: contentRevisions.summary,
      kind: contentRevisions.kind,
      hasSnapshot: sql<number>`CASE WHEN ${contentRevisions.snapshot} IS NOT NULL THEN 1 ELSE 0 END`,
      createdAt: contentRevisions.createdAt,
      authorId: contentRevisions.authorId,
      authorName: users.name,
      authorEmail: users.email,
    })
    .from(contentRevisions)
    .leftJoin(users, eq(contentRevisions.authorId, users.id))
    .where(eq(contentRevisions.itemId, id))
    .orderBy(desc(contentRevisions.createdAt), desc(contentRevisions.id))
    .limit(MAX_REVISIONS_RETURNED)

  const revisions: RevisionSummary[] = rows.map(r => ({
    id: r.id,
    title: r.title,
    summary: r.summary,
    kind: (r.kind ?? 'milestone') as RevisionKind,
    hasSnapshot: Boolean(r.hasSnapshot),
    createdAt: r.createdAt,
    authorId: r.authorId,
    authorName: r.authorName ?? null,
    authorEmail: includeEmail ? (r.authorEmail ?? null) : null,
  }))

  return { revisions }
})

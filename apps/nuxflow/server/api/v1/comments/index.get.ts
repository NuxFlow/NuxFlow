import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { parseQuery } from '../../../utils/validate'
import { comments, contentItems, users } from '@nuxflow/db/schema'
import { and, eq, desc, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import { parsePagination } from '../../../utils/pagination'
import { requireSiteId } from '../../../utils/site-context'
import type { AdminComment } from '../../../../shared/lib/comment-types'
import { containsText } from '../../../utils/db-helpers'

const querySchema = z.object({
  status: z.enum(['all', 'pending', 'approved', 'spam', 'trash']).default('pending'),
  // Find by comment text or commenter name.
  q: z.string().trim().max(200).optional(),
  page: z.string().optional(),
  limit: z.string().optional(),
})

export default defineEventHandler(async (event) => {
  await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const query = parseQuery(event, querySchema)
  const { status } = query
  const { page, limit, offset } = parsePagination(query, 50, 100)

  const conditions = [eq(comments.siteId, siteId)]
  if (status !== 'all') {
    conditions.push(eq(comments.status, status))
  }
  if (query.q) {
    conditions.push(containsText([comments.body, comments.guestName, comments.guestEmail, users.name, users.email], query.q)!)
  }

  // The comment a reply answers, for "In reply to …" (QA GAP-004).
  const parent = alias(comments, 'parent_comment')
  const parentUser = alias(users, 'parent_user')
  const rows = await db
    .select({
      id: comments.id,
      body: comments.body,
      status: comments.status,
      createdAt: comments.createdAt,
      parentId: comments.parentId,
      guestName: comments.guestName,
      guestEmail: comments.guestEmail,
      authorId: comments.authorId,
      authorName: users.name,
      authorEmail: users.email,
      itemId: comments.itemId,
      itemTitle: contentItems.title,
      itemSlug: contentItems.slug,
      parentAuthorName: sql<string | null>`coalesce(${parentUser.name}, ${parent.guestName})`,
    })
    .from(comments)
    .leftJoin(users, eq(comments.authorId, users.id))
    .leftJoin(contentItems, eq(comments.itemId, contentItems.id))
    .leftJoin(parent, and(eq(parent.id, comments.parentId), eq(parent.siteId, siteId)))
    .leftJoin(parentUser, eq(parentUser.id, parent.authorId))
    .where(and(...conditions))
    .orderBy(desc(comments.createdAt))
    .limit(limit)
    .offset(offset)

  const [[total], counts] = await Promise.all([
    db.select({ n: sql<number>`count(*)` }).from(comments).leftJoin(users, eq(comments.authorId, users.id)).where(and(...conditions)),
    // Per-status totals for the tabs (one grouped query).
    db.select({ status: comments.status, n: sql<number>`count(*)` }).from(comments).where(eq(comments.siteId, siteId)).groupBy(comments.status),
  ])

  return {
    comments: rows satisfies AdminComment[],
    total: total?.n ?? 0,
    page,
    limit,
    counts: Object.fromEntries(counts.map(c => [c.status, c.n])) as Partial<Record<AdminComment['status'], number>>,
  }
})

import { defineEventHandler, getRouterParam } from 'h3'
import { requireSiteId } from '../../../../utils/site-context'
import { useDb, useReplicaDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { getContentItemOrThrow } from '../../../../utils/content-queries'
import { checkContentAccess } from '../../../../utils/content-access'
import { comments, users } from '@nuxflow/db/schema'
import type { PublicComment } from '../../../../../shared/lib/comment-types'
import { and, eq, desc, inArray } from 'drizzle-orm'

export default defineEventHandler(async (event) => {
  const siteId = requireSiteId(event)
  const itemId = getRouterParam(event, 'id')!

  const db = useReplicaDb(event)

  // Pending/spam comments are for moderators only — the same editor floor as the
  // moderation routes (api/v1/comments/**). Any site role used to be enough, which showed
  // the moderation queue to every self-registered `member`. (Site-scoped: accounts are
  // global, so a role on another site counts for nothing here.)
  const canModerate = await requireRole(event, 'editor').then(() => true, () => false)

  // Read the item's gate fields from the primary DB so replica lag cannot briefly expose
  // comments on a newly gated or unpublished page.
  const item = await getContentItemOrThrow(useDb(event), siteId, itemId, 'Content item not found', {
    status: true, visibility: true, settings: true, sourceItemId: true,
  })

  // Everyone else sees a page's discussion only where they could see the page itself:
  // published, and past the same members/tier gate as GET /api/public/pages. Without this,
  // an item id was enough to read the comments on a draft, private or members-only page.
  if (!canModerate) {
    const gate = item.status === 'published'
      ? await checkContentAccess(event, { id: itemId, sourceItemId: item.sourceItemId, visibility: item.visibility, settings: item.settings as Record<string, unknown> | null }, siteId)
      : { blocked: true }
    if (gate) throw notFound('Content item not found')
  }

  // Only what a page's discussion shows: never an email address (Admin → Comments has
  // those) or the commenter's account id. A signed-in commenter has no guest name, so their
  // account name is looked up here — without it they all showed as "Anonymous".
  const rows: PublicComment[] = await db.select({
    id: comments.id,
    body: comments.body,
    createdAt: comments.createdAt,
    parentId: comments.parentId,
    status: comments.status,
    guestName: comments.guestName,
    authorName: users.name,
  })
    .from(comments)
    .leftJoin(users, eq(comments.authorId, users.id))
    .where(and(
      eq(comments.itemId, itemId),
      eq(comments.siteId, siteId),
      // The team also sees comments waiting for approval (marked as such on the page) —
      // never spam or trash, which used to show on the live page as if published.
      canModerate ? inArray(comments.status, ['approved', 'pending']) : eq(comments.status, 'approved'),
    ))
    .orderBy(desc(comments.createdAt))
    .limit(200)

  return { comments: rows }
})

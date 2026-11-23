import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { users } from '@nuxflow/db/schema'
import { useDb } from './db'
import { notifySiteRole, sendNotification } from './notify'

interface ReviewItem { id: string; title: string; status: string; authorId: string | null }

/**
 * The review workflow's notices, after a content write changed an item's status:
 * - into `review`: the editors hear that it's waiting (not whoever sent it);
 * - out of `review` by someone else: the author hears it was published, or sent back as a draft.
 * Shared by the content PATCH route and the MCP tools. Never throws — a failed notice
 * mustn't fail the save.
 */
export async function notifyReviewChange(event: H3Event, siteId: string, before: ReviewItem, after: ReviewItem, actorId: string | null): Promise<void> {
  if (before.status === after.status) return
  const link = `/admin/content/${after.id}`
  try {
    if (after.status === 'review') {
      const actor = actorId ? await useDb(event).query.users.findFirst({ where: eq(users.id, actorId), columns: { name: true } }) : null
      await notifySiteRole(event, {
        siteId,
        minRole: 'editor',
        excludeUserId: actorId ?? undefined,
        type: 'content.review',
        title: 'Waiting for review',
        body: `${actor?.name ?? 'An author'} sent “${after.title}” for review.`,
        pushUrl: link,
        actionLabel: 'Review it',
      })
      return
    }
    if (before.status !== 'review' || !after.authorId || after.authorId === actorId) return
    if (after.status === 'published' || after.status === 'scheduled') {
      await sendNotification({
        siteId,
        userId: after.authorId,
        type: 'content.reviewed',
        title: after.status === 'published' ? 'Published' : 'Scheduled to publish',
        body: `“${after.title}” was approved${after.status === 'published' ? ' and is live' : ' and will publish at its scheduled time'}.`,
        pushUrl: link,
        actionLabel: 'Open it',
      }, event)
    }
    else if (after.status === 'draft') {
      await sendNotification({
        siteId,
        userId: after.authorId,
        type: 'content.reviewed',
        title: 'Sent back to you',
        body: `“${after.title}” was returned as a draft for changes.`,
        pushUrl: link,
        actionLabel: 'Open it',
      }, event)
    }
  }
  catch (err) {
    console.error('[notify] Review notification failed:', err)
  }
}

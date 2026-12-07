import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { ulid } from 'ulid'
import { comments } from '@nuxflow/db/schema'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { parseBody } from '../../../../utils/validate'
import { buildAuditLogInsert, batchWithAudit } from '../../../../utils/audit'
import { getCommentByIdOrThrow } from '../../../../utils/resource-queries'
import { scopedById } from '../../../../utils/db-helpers'
import { requireSiteId } from '../../../../utils/site-context'
import { purgeCommentedPage } from '../../../../utils/comment-cache'

const bodySchema = z.object({
  body: z.string().trim().min(1, 'Reply cannot be empty').max(5000),
})

/**
 * Post an approved staff reply to a comment (and approve the parent if it was pending).
 */
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const body = await parseBody(event, bodySchema)

  const parent = await getCommentByIdOrThrow(db, siteId, id)
  const replyId = ulid()

  const statements: Array<Parameters<typeof batchWithAudit>[1][number]> = [
    db.insert(comments).values({
      id: replyId,
      siteId,
      itemId: parent.itemId,
      authorId: userId,
      parentId: parent.id,
      body: body.body,
      status: 'approved',
    }),
  ]

  if (parent.status === 'pending') {
    statements.push(
      db.update(comments)
        .set({ status: 'approved' })
        .where(scopedById(comments.id, parent.id, comments.siteId, siteId)),
    )
  }

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'create',
    resource: 'comment',
    resourceId: replyId,
    after: { parentId: parent.id, itemId: parent.itemId, status: 'approved' },
  })

  await batchWithAudit(db, statements, auditInsert)
  await purgeCommentedPage(event, db, siteId, parent.itemId, true)

  return {
    id: replyId,
    parentId: parent.id,
    itemId: parent.itemId,
    status: 'approved',
  }
})

import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { and, eq, isNull } from 'drizzle-orm'
import { useDb } from '../../../utils/db'
import { scopedById } from '../../../utils/db-helpers'
import { requireRole } from '../../../utils/permissions'
import { parseQuery } from '../../../utils/validate'
import { getEmailMessageOrThrow, deleteEmailObjects, deleteEmailObjectsBatch } from '../../../utils/inbox'
import { writeAuditLog } from '../../../utils/audit'
import { noContent } from '../../../utils/response'
import { emailMessages } from '@nuxflow/db/schema'
import { requireSiteId } from '../../../utils/site-context'

const querySchema = z.object({
  scope: z.enum(['message', 'thread']).default('message'),
})

/** Permanently deletes one message, or its whole thread (?scope=thread), and stored R2 objects. */
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const { scope } = parseQuery(event, querySchema)

  const message = await getEmailMessageOrThrow(db, siteId, id)
  if (message.contentItemId) notFound('Message not found')

  if (scope === 'thread') {
    const threadMessages = await db.query.emailMessages.findMany({
      where: and(
        eq(emailMessages.siteId, siteId),
        eq(emailMessages.threadId, message.threadId),
        isNull(emailMessages.contentItemId),
      ),
      columns: { id: true, rawKey: true, attachments: true },
    })
    await db.delete(emailMessages).where(and(
      eq(emailMessages.siteId, siteId),
      eq(emailMessages.threadId, message.threadId),
      isNull(emailMessages.contentItemId),
    ))
    await deleteEmailObjectsBatch(event, threadMessages)
    await writeAuditLog(event, userId, {
      action: 'delete',
      resource: 'email_message',
      resourceId: id,
      before: { threadId: message.threadId, deletedCount: threadMessages.length },
    })
    return noContent(event)
  }

  await db.delete(emailMessages).where(scopedById(emailMessages.id, id, emailMessages.siteId, siteId))
  await deleteEmailObjects(event, message)
  await writeAuditLog(event, userId, {
    action: 'delete',
    resource: 'email_message',
    resourceId: id,
    before: { direction: message.direction },
  })
  return noContent(event)
})

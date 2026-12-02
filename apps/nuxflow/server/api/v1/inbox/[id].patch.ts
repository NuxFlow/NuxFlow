import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { and, eq, isNull } from 'drizzle-orm'
import { useDb } from '../../../utils/db'
import { scopedById } from '../../../utils/db-helpers'
import { requireRole } from '../../../utils/permissions'
import { parseBody } from '../../../utils/validate'
import { assertValidAssignee, getEmailMessageOrThrow } from '../../../utils/inbox'
import { writeAuditLog } from '../../../utils/audit'
import { emailMessages } from '@nuxflow/db/schema'
import { requireSiteId } from '../../../utils/site-context'

const bodySchema = z.object({
  status: z.enum(['new', 'read', 'archived', 'spam']).optional(),
  // The AI's sorting can be corrected by hand.
  category: z.enum(['lead', 'support', 'spam', 'other']).optional(),
  assignedToUserId: z.string().nullable().optional(),
  notes: z.string().max(10_000).nullable().optional(),
  /** 'thread' applies status (e.g. mark whole thread read) to every inbound message in this thread. */
  scope: z.enum(['message', 'thread']).default('message'),
}).refine(
  b => b.status !== undefined || b.category !== undefined || b.assignedToUserId !== undefined || b.notes !== undefined,
  'Nothing to change',
)

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const body = await parseBody(event, bodySchema)

  const message = await getEmailMessageOrThrow(db, siteId, id)
  if (message.contentItemId) notFound('Message not found')
  if (body.assignedToUserId) {
    await assertValidAssignee(db, siteId, body.assignedToUserId)
  }

  const status = body.status ?? message.status
  // Status and category move together: "Not spam" out of the Spam folder takes the spam
  // label off too (it used to stay), and marking something spam labels it spam.
  let category = body.category ?? message.category
  if (!body.category) {
    if (status === 'spam') category = 'spam'
    else if (message.status === 'spam' && category === 'spam') category = 'other'
  }
  const assignedToUserId = body.assignedToUserId !== undefined ? body.assignedToUserId : message.assignedToUserId
  const notes = body.notes !== undefined ? (body.notes?.trim() ? body.notes : null) : message.notes

  if (body.scope === 'thread' && body.status) {
    const threadPatch: Partial<typeof emailMessages.$inferInsert> = { status }
    if (body.category !== undefined || status === 'spam') threadPatch.category = category
    await db.update(emailMessages)
      .set(threadPatch)
      .where(and(
        eq(emailMessages.siteId, siteId),
        eq(emailMessages.threadId, message.threadId),
        eq(emailMessages.direction, 'inbound'),
        isNull(emailMessages.contentItemId),
      ))
  }

  await db.update(emailMessages)
    .set({ status, category, assignedToUserId, notes })
    .where(scopedById(emailMessages.id, id, emailMessages.siteId, siteId))

  await writeAuditLog(event, userId, {
    action: 'update',
    resource: 'email_message',
    resourceId: id,
    before: {
      status: message.status,
      category: message.category,
      assignedToUserId: message.assignedToUserId,
      hasNotes: Boolean(message.notes),
    },
    after: {
      status,
      category,
      assignedToUserId,
      hasNotes: Boolean(notes),
      scope: body.scope,
    },
  })
  return { id, status, category, assignedToUserId, notes }
})

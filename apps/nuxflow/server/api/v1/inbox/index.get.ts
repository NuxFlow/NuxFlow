import { z } from 'zod'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { parseQuery } from '../../../utils/validate'
import { parsePagination } from '../../../utils/pagination'
import { countUnreadInbox, inInboxCondition, listInboxTeamMembers } from '../../../utils/inbox'
import { emailMessages, mailboxes, users } from '@nuxflow/db/schema'
import { and, desc, eq, inArray, isNull, like, or, sql } from 'drizzle-orm'
import { requireSiteId } from '../../../utils/site-context'
import type { InboxListResponse } from '../../../../shared/lib/inbox-types'

const querySchema = z.object({
  // Lightweight sub-queries share the /api/v1/inbox address to stay within Nitro's TS2589 route ceiling.
  mode: z.enum(['list', 'unread', 'team']).default('list'),
  // 'inbox' = everything not yet archived or marked spam. 'sent' = outbound replies & composed mail.
  folder: z.enum(['inbox', 'new', 'sent', 'archived', 'spam']).default('inbox'),
  mailboxId: z.string().optional(),
  category: z.enum(['lead', 'support', 'other']).optional(),
  assignedTo: z.string().optional(),
  q: z.string().max(200).optional(),
  page: z.coerce.number().optional(),
  limit: z.coerce.number().optional(),
})

/**
 * Messages for Admin → Inbox, newest first. Lists individual inbound messages (or outbound
 * messages in the Sent folder) — the detail route returns the whole thread. Only 'inbox'-kind
 * mailboxes; post-by-email records belong to their author and never show here.
 */
export default defineEventHandler(async (event) => {
  await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const query = parseQuery(event, querySchema)

  if (query.mode === 'unread') {
    return { unread: await countUnreadInbox(db, siteId) }
  }
  if (query.mode === 'team') {
    return { members: await listInboxTeamMembers(db, siteId) }
  }

  const { limit, offset, page } = parsePagination(query, 50, 100)

  const conditions = [
    eq(emailMessages.siteId, siteId),
    isNull(emailMessages.contentItemId),
    inInboxCondition(),
  ]
  if (query.folder === 'sent') {
    conditions.push(eq(emailMessages.direction, 'outbound'))
  }
  else {
    conditions.push(eq(emailMessages.direction, 'inbound'))
    if (query.folder === 'inbox') conditions.push(inArray(emailMessages.status, ['new', 'read']))
    else conditions.push(eq(emailMessages.status, query.folder))
  }
  if (query.mailboxId) conditions.push(eq(emailMessages.mailboxId, query.mailboxId))
  if (query.category) conditions.push(eq(emailMessages.category, query.category))
  if (query.assignedTo === 'unassigned') conditions.push(isNull(emailMessages.assignedToUserId))
  else if (query.assignedTo) conditions.push(eq(emailMessages.assignedToUserId, query.assignedTo))
  const q = query.q?.trim().replace(/[%_]/g, '')
  if (q) {
    const term = `%${q}%`
    conditions.push(or(
      like(emailMessages.subject, term),
      like(emailMessages.fromAddress, term),
      like(emailMessages.fromName, term),
      like(emailMessages.toAddress, term),
      like(emailMessages.snippet, term),
      like(emailMessages.textBody, term),
    )!)
  }

  const where = and(...conditions)
  const [rows, [total], unread] = await Promise.all([
    db.select({
      id: emailMessages.id,
      threadId: emailMessages.threadId,
      direction: emailMessages.direction,
      mailboxId: emailMessages.mailboxId,
      mailboxName: mailboxes.name,
      fromAddress: emailMessages.fromAddress,
      fromName: emailMessages.fromName,
      toAddress: emailMessages.toAddress,
      subject: emailMessages.subject,
      snippet: emailMessages.snippet,
      status: emailMessages.status,
      category: emailMessages.category,
      aiSummary: emailMessages.aiSummary,
      assignedToUserId: emailMessages.assignedToUserId,
      assignedToName: users.name,
      hasNotes: sql<boolean>`${emailMessages.notes} is not null and length(trim(${emailMessages.notes})) > 0`,
      attachmentCount: sql<number>`coalesce(json_array_length(${emailMessages.attachments}), 0)`,
      createdAt: emailMessages.createdAt,
    })
      .from(emailMessages)
      .leftJoin(mailboxes, eq(mailboxes.id, emailMessages.mailboxId))
      .leftJoin(users, eq(users.id, emailMessages.assignedToUserId))
      .where(where)
      .orderBy(desc(emailMessages.createdAt))
      .limit(limit)
      .offset(offset),
    db.select({ n: sql<number>`count(*)` }).from(emailMessages)
      .leftJoin(mailboxes, eq(mailboxes.id, emailMessages.mailboxId))
      .where(where),
    countUnreadInbox(db, siteId),
  ])

  return {
    messages: rows.map(r => ({ ...r, hasNotes: Boolean(r.hasNotes) })),
    total: total?.n ?? 0,
    unread,
    page,
    limit,
  } satisfies InboxListResponse
})

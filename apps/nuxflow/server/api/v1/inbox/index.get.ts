import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { parseQuery } from '../../../utils/validate'
import { parsePagination } from '../../../utils/pagination'
import { countUnreadInbox, inInboxCondition, listInboxTeamMembers } from '../../../utils/inbox'
import { emailLog, emailMessages, mailboxes, users } from '@nuxflow/db/schema'
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { requireSiteId } from '../../../utils/site-context'
import type { InboxListResponse } from '../../../../shared/lib/inbox-types'
import { containsText } from '../../../utils/db-helpers'

const querySchema = z.object({
  // Lightweight sub-queries share the /api/v1/inbox address to stay within Nitro's TS2589 route ceiling.
  mode: z.enum(['list', 'unread', 'team', 'log']).default('list'),
  // 'inbox' = everything not yet archived or marked spam. 'sent' = outbound replies & composed mail.
  folder: z.enum(['inbox', 'new', 'sent', 'archived', 'spam']).default('inbox'),
  status: z.enum(['all', 'sent', 'failed']).default('all'),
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
  const query = parseQuery(event, querySchema)
  if (query.mode === 'log') {
    await requireRole(event, 'admin')
    const db = useDb(event)
    const siteId = requireSiteId(event)
    const { limit, offset, page } = parsePagination(query, 25, 100)
    const conds = [eq(emailLog.siteId, siteId)]
    if (query.status !== 'all') conds.push(eq(emailLog.status, query.status))
    const search = containsText([emailLog.toAddress, emailLog.subject, emailLog.category, emailLog.error], query.q)
    if (search) conds.push(search)
    const where = and(...conds)
    const [logs, [total]] = await Promise.all([
      db.select({
        id: emailLog.id,
        toAddress: emailLog.toAddress,
        subject: emailLog.subject,
        category: emailLog.category,
        provider: emailLog.provider,
        status: emailLog.status,
        error: emailLog.error,
        createdAt: emailLog.createdAt,
      })
        .from(emailLog)
        .where(where)
        .orderBy(desc(emailLog.createdAt))
        .limit(limit)
        .offset(offset),
      db.select({ n: sql<number>`count(*)` }).from(emailLog).where(where),
    ])
    return { logs, total: Number(total?.n ?? 0), page, limit }
  }

  await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)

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
  const search = containsText([
    emailMessages.subject,
    emailMessages.fromAddress,
    emailMessages.fromName,
    emailMessages.toAddress,
    emailMessages.snippet,
    emailMessages.textBody,
  ], query.q)
  if (search) conditions.push(search)

  const where = and(...conditions)
  // One row per conversation (QA GAP-014: "Test one" and "Re: Test one" were two rows): the
  // newest message of each thread among those matching, by a window over the filtered set.
  const thread = sql`coalesce(${emailMessages.threadId}, ${emailMessages.id})`
  const ranked = db.select({
    id: emailMessages.id,
    rn: sql<number>`row_number() over (partition by ${thread} order by ${emailMessages.createdAt} desc, ${emailMessages.id} desc)`.as('rn'),
  })
    .from(emailMessages)
    .leftJoin(mailboxes, eq(mailboxes.id, emailMessages.mailboxId))
    .where(where)
    .as('ranked')
  const newestOnly = and(eq(emailMessages.siteId, siteId), eq(ranked.rn, 1))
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
      // Every message in the conversation, both directions, for the list's count.
      threadCount: sql<number>`(select count(*) from email_messages t where t.site_id = ${emailMessages.siteId} and t.thread_id = ${emailMessages.threadId})`,
      createdAt: emailMessages.createdAt,
    })
      .from(emailMessages)
      .innerJoin(ranked, eq(ranked.id, emailMessages.id))
      .leftJoin(mailboxes, eq(mailboxes.id, emailMessages.mailboxId))
      .leftJoin(users, eq(users.id, emailMessages.assignedToUserId))
      .where(newestOnly)
      .orderBy(desc(emailMessages.createdAt))
      .limit(limit)
      .offset(offset),
    db.select({ n: sql<number>`count(*)` }).from(emailMessages)
      .innerJoin(ranked, eq(ranked.id, emailMessages.id))
      .where(newestOnly),
    countUnreadInbox(db, siteId),
  ])

  return {
    messages: rows.map(r => ({ ...r, hasNotes: Boolean(r.hasNotes), threadCount: Math.max(1, Number(r.threadCount) || 1) })),
    total: total?.n ?? 0,
    unread,
    page,
    limit,
  } satisfies InboxListResponse
})

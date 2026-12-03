import { defineEventHandler, getRouterParam } from 'h3'
import { and, eq } from 'drizzle-orm'
import { emailMessages, mailboxes } from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { writeAuditLog } from '../../../utils/audit'
import { noContent } from '../../../utils/response'
import { requireSiteId } from '../../../utils/site-context'
import { CHAT_MAILBOX_LOCAL_PART, STAYS_MAILBOX_LOCAL_PART } from '../../../utils/inbound-email'

/**
 * Deletes an inbox address. Its messages are kept and stay in the Inbox — they just lose
 * their mailbox link (email_messages.mailbox_id is a plain column for exactly this; see
 * inInboxCondition()). The system mailboxes (chatbot leads, holiday-let enquiries) can't be deleted.
 */
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const mailbox = await db.query.mailboxes.findFirst({
    where: and(eq(mailboxes.id, id), eq(mailboxes.siteId, siteId), eq(mailboxes.kind, 'inbox')),
  })
  if (!mailbox) notFound('Mailbox not found')
  // Chatbot leads land here (chatbot.ts recreates it, but the leads would lose their address).
  if (mailbox.localPart === CHAT_MAILBOX_LOCAL_PART) validationError('The website chat address keeps your chat enquiries and can’t be deleted. Turn it off to stop its notifications.')
  if (mailbox.localPart === STAYS_MAILBOX_LOCAL_PART) validationError('The holiday-let enquiries address keeps the enquiries sent from your Availability calendar and can’t be deleted.')

  await db.batch([
    db.update(emailMessages).set({ mailboxId: null }).where(and(eq(emailMessages.siteId, siteId), eq(emailMessages.mailboxId, id))),
    db.delete(mailboxes).where(and(eq(mailboxes.id, id), eq(mailboxes.siteId, siteId))),
  ])
  await writeAuditLog(event, userId, { action: 'delete', resource: 'mailbox', resourceId: id, before: { localPart: mailbox.localPart } })
  return noContent(event)
})

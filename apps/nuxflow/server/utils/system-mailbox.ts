import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { mailboxes, sites } from '@nuxflow/db/schema'
import type { Db } from './db'
import { ensureInboundHandle, mailboxAddresses } from './inbox'

/**
 * An Inbox address the site's own features write to (chatbot leads, holiday-let enquiries),
 * made the first time it's needed. Real email sent to it goes to the catch-all or bounces
 * (inbound-email.ts `findMailbox()`), and it can't be deleted. Returns its id and the address
 * a reply from the Inbox should come from: the site's own, or its platform alias when the
 * deployment has a shared inbound domain.
 */
export async function systemMailbox(event: H3Event, db: Db, siteId: string, localPart: string, name: string): Promise<{ id: string; address: string }> {
  const site = await db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { domain: true } })
  const domain = site?.domain ?? ''
  let mailbox = await db.query.mailboxes.findFirst({ where: and(eq(mailboxes.siteId, siteId), eq(mailboxes.localPart, localPart)) })
  if (!mailbox) {
    // notify off: each feature sends its own notification, which says more than "new email".
    await db.insert(mailboxes).values({ id: ulid(), siteId, localPart, name, kind: 'inbox', notify: false })
      .onConflictDoNothing()
    mailbox = await db.query.mailboxes.findFirst({ where: and(eq(mailboxes.siteId, siteId), eq(mailboxes.localPart, localPart)) })
  }
  const handle = await ensureInboundHandle(event, db, siteId).catch(() => null)
  const { siteAddress, platformAddress } = mailboxAddresses(localPart, domain, handle)
  return { id: mailbox!.id, address: platformAddress ?? siteAddress }
}

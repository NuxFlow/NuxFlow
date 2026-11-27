import { defineEventHandler } from 'h3'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { getPostMailbox, describePostAddress } from '../../../../utils/post-address'
import { users } from '@nuxflow/db/schema'
import { eq } from 'drizzle-orm'
import { requireSiteId } from '../../../../utils/site-context'
import type { PostAddressInfo } from '../../../../../shared/lib/accounts-types'

/** The caller's secret post-by-email address on this site, or `{ address: null }`. */
export default defineEventHandler(async (event): Promise<PostAddressInfo> => {
  const { userId } = await requireRole(event, 'author')
  const db = useDb(event)
  const siteId = requireSiteId(event)

  const [mailbox, user] = await Promise.all([
    getPostMailbox(db, siteId, userId),
    db.query.users.findFirst({ where: eq(users.id, userId), columns: { email: true } }),
  ])
  if (!mailbox) return { address: null, senderEmail: user?.email ?? null }

  return {
    address: await describePostAddress(event, db, siteId, mailbox.localPart),
    enabled: mailbox.enabled,
    senderEmail: user?.email ?? null,
    createdAt: mailbox.createdAt,
  }
})

import { defineEventHandler } from 'h3'
import { membershipTiers } from '@nuxflow/db/schema'
import { eq } from 'drizzle-orm'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'

// Author+: the editor's "Content access" control lists tiers for gating a page. Changing
// tiers stays admin-only (POST/PATCH/DELETE).
export default defineEventHandler(async (event) => {
  await requireRole(event, 'author')
  const db = useDb(event)
  const siteId = requireSiteId(event)

  const tiers = await db.query.membershipTiers.findMany({
    where: eq(membershipTiers.siteId, siteId),
    orderBy: (t, { asc }) => [asc(t.price)],
  })

  return { tiers }
})

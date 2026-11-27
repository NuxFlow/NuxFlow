import { defineEventHandler, setHeader } from 'h3'
import { membershipTiers } from '@nuxflow/db/schema'
import { eq } from 'drizzle-orm'
import { useReplicaDb } from '../../utils/db'
import { resolveStringSetting, resolveBooleanSetting } from '../../utils/settings'
import { withEdgeCache } from '../../utils/edge-cache'
import { requireSiteId } from '../../utils/site-context'
import type { PublicTier } from '../../../shared/lib/membership-types'

const CACHE_MAX_AGE = 300

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', `public, max-age=${CACHE_MAX_AGE}, stale-while-revalidate=3600`)

  return withEdgeCache(event, CACHE_MAX_AGE, async () => {
    const db = useReplicaDb(event)
    const siteId = requireSiteId(event)

    const [tiers, signupsDisabled, signupsDisabledMessage] = await Promise.all([
      db.query.membershipTiers.findMany({
        where: eq(membershipTiers.siteId, siteId),
        orderBy: (t, { asc }) => [asc(t.price)],
        columns: {
          id: true,
          name: true,
          description: true,
          price: true,
          currency: true,
          interval: true,
          features: true,
          isActive: true,
        },
      }),
      resolveBooleanSetting(event, 'payments.signups_disabled'),
      resolveStringSetting(event, 'payments.signups_disabled_message'),
    ])

    return {
      tiers: tiers.filter(t => t.isActive) satisfies PublicTier[],
      signupsDisabled,
      signupsDisabledMessage: (signupsDisabledMessage as string | null) || 'New signups are temporarily paused.',
    }
  })
})

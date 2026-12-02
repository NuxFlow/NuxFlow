import { getFallbackEnv } from '../utils/cf-env'
import { useDb } from '../utils/db'
import { createSystemEvent } from '../utils/system-event'
import { isMemberPool } from '../utils/control-plane'
import { isHostingPlatform } from '../utils/hosting-platform'
import { poolBindings } from '../utils/pools'
import { pushPlansToPools } from '../utils/pool-sites'
import { syncSiteDirectory } from '../utils/site-directory'
import { eventForSite, getPrimarySite } from '../utils/site-info'
import { sendNotification } from '../utils/notify'
import { resolveStringSetting, saveSetting } from '../utils/settings'
import { utcDay } from '../utils/utc-day'

/**
 * Hourly: rebuilds the site directory the front-door router reads (site-directory.ts)
 * from what the member pools report, and keeps hosting plans in sync across pools.
 * Does nothing on an install without pool bindings, with hosting off, or on a pool.
 */
export const syncPoolDirectory = async () => {
  if (isMemberPool()) return { skipped: 'member pool' }
  const event = createSystemEvent({ env: getFallbackEnv() })
  if (!poolBindings(event).length) return { skipped: 'no pools' }
  const db = useDb(event)
  if (!(await isHostingPlatform(db))) return { skipped: 'hosting off' }

  const [result, planSync] = await Promise.all([
    syncSiteDirectory(event, { reconcileKv: false }),
    pushPlansToPools(event),
  ])
  const failedPlanPools = planSync.filter(r => !r.ok).map(r => r.binding)
  const unreachable = [...new Set([...result.unreachable, ...failedPlanPools])]

  if (result.conflicts.length || unreachable.length) {
    console.warn('[pool-directory-sync]', JSON.stringify({ conflicts: result.conflicts, unreachable }))
  }
  if (unreachable.length) {
    const primary = await getPrimarySite(event)
    if (primary) {
      const today = utcDay()
      const pEvent = eventForSite(event, primary.id)
      const lastDay = await resolveStringSetting(pEvent, 'pools.unreachable_alert_day').catch(() => '')
      if (lastDay !== today) {
        await saveSetting(pEvent, 'pools.unreachable_alert_day', today).catch(() => {})
        await sendNotification({
          siteId: primary.id,
          type: 'system.pool_unreachable',
          title: `Unreachable pool${unreachable.length === 1 ? '' : 's'}: ${unreachable.join(', ')}`,
          body: `The hourly pool sync could not reach: ${unreachable.join(', ')}. Check Super Admin → Pools.`,
          url: '/admin/super/pools',
        }, pEvent).catch(() => {})
      }
    }
  }
  return { routed: result.routed, added: result.added.length, removed: result.removed.length }
}

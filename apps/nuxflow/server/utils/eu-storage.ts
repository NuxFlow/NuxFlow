import type { H3Event } from 'h3'
import { useDb } from './db'
import { getDataJurisdiction } from './control-plane'
import { callPool, dataLocations, getPoolCapacityConfig, poolBindings } from './pools'
import { parseDataJurisdiction, type DataLocations } from '../../shared/lib/data-location'

/**
 * Where a hosting customer who asked for EU storage gets their site. Unlike an ordinary
 * sign-up (pickAvailablePool()), there's no falling back to wherever has room: a place that
 * isn't known to be in the EU is never an answer.
 */
export interface EuPlace {
  /** Null = the control plane, when its own data is stored in the EU. */
  poolId: string | null
  /** False when it's full or draining: no new sign-ups, but good enough for one already paid for. */
  hasRoom: boolean
}

/**
 * The best EU place for a site: the plan's own pool when that's in the EU, then any other
 * with room, then one without. Null when nothing in the EU can be reached.
 */
export async function pickEuPlace(event: H3Event, preferredPoolId: string | null): Promise<EuPlace | null> {
  const capacity = await getPoolCapacityConfig(useDb(event))
  const found = await Promise.all(poolBindings(event).map(async ({ binding, stub }): Promise<EuPlace | null> => {
    try {
      const status = await callPool(stub.status(), binding)
      if (!status.poolId || parseDataJurisdiction(status.jurisdiction) !== 'eu') return null
      const rule = capacity[status.poolId]
      const full = rule?.maxSites != null && status.siteCount >= rule.maxSites
      return { poolId: status.poolId, hasRoom: !rule?.draining && !full }
    }
    catch {
      return null
    }
  }))
  const places = found.filter((p): p is EuPlace => p !== null)
  // Last, so customer sites stay off the control plane unless the plan puts them there.
  if (getDataJurisdiction() === 'eu') places.push({ poolId: null, hasRoom: true })
  const withRoom = places.filter(p => p.hasRoom)
  return withRoom.find(p => p.poolId === preferredPoolId) ?? withRoom[0]
    ?? places.find(p => p.poolId === preferredPoolId) ?? places[0] ?? null
}

// The sign-up page and My hosting ask on every visit, and each answer means calling every
// pool. A minute out of date is fine there: checkout asks again (pickEuPlace()).
const TTL_MS = 60_000
let available: { value: boolean; until: number } | null = null
let locations: { value: DataLocations; until: number } | null = null

export async function euStorageAvailable(event: H3Event): Promise<boolean> {
  if (available && available.until > Date.now()) return available.value
  const value = (await pickEuPlace(event, null))?.hasRoom === true
  available = { value, until: Date.now() + TTL_MS }
  return value
}

export async function cachedDataLocations(event: H3Event): Promise<DataLocations> {
  if (locations && locations.until > Date.now()) return locations.value
  const value = await dataLocations(event)
  // One pool timing out shouldn't hide where its sites are for a whole minute.
  if (Object.keys(value.pools).length === poolBindings(event).length) locations = { value, until: Date.now() + TTL_MS }
  return value
}

export function clearEuStorageCache(): void {
  available = null
  locations = null
}

// Where a NuxFlow database and its files are stored. A Cloudflare "jurisdiction" is a
// promise that stored data stays in that region; it can only be chosen when the database,
// KV namespace or bucket is created. It says nothing about where a request is handled, so
// wording is always "stored in the EU", never "only processed in the EU". Import-free.

export type DataJurisdiction = 'eu'

/** Anything but a jurisdiction we know reads as "no promise" (null), never as EU. */
export function parseDataJurisdiction(value: unknown): DataJurisdiction | null {
  return typeof value === 'string' && value.trim().toLowerCase() === 'eu' ? 'eu' : null
}

/** GET /_nuxflow/data-locations: where each database of this deployment is stored. */
export interface DataLocations {
  controlPlane: DataJurisdiction | null
  /** By pool id. A pool that didn't answer is missing, which is not the same as null. */
  pools: Record<string, DataJurisdiction | null>
}

/** `poolId` null = the control plane. Undefined = not known (the pool didn't answer). */
export function locationOf(locations: DataLocations | null | undefined, poolId: string | null | undefined): DataJurisdiction | null | undefined {
  if (!locations) return undefined
  return poolId ? locations.pools[poolId] : locations.controlPlane
}

/** "Pool: clientx (EU)" — for select lists, which can't hold a badge. */
export function placeLabel(label: string, location: DataJurisdiction | null | undefined): string {
  return location === 'eu' ? `${label} (EU)` : label
}

import type { DataLocations } from '#shared/lib/data-location'
import { locationOf, placeLabel } from '#shared/lib/data-location'

/**
 * Where the control panel and each pool store their data, for the EU tags across Super
 * Admin. Asked for after the page opens (it calls every pool), so a tag may appear a
 * moment later; until then `locations` is empty and nothing is claimed either way.
 */
export function useDataLocations() {
  const { data: locations } = useFetch<DataLocations>('/_nuxflow/data-locations', { key: 'data-locations', lazy: true, server: false })
  /** `poolId` null = the control panel. Undefined = not known (yet). */
  const location = (poolId: string | null | undefined) => locationOf(locations.value, poolId)
  return {
    locations,
    location,
    /** "Pool: clientx (EU)", for select lists. */
    poolLabel: (poolId: string) => placeLabel(`Pool: ${poolId}`, location(poolId)),
    controlPanelLabel: (label = 'This control panel') => placeLabel(label, location(null)),
  }
}

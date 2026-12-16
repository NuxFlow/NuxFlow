import { describe, expect, it } from 'vitest'
import { locationOf, parseDataJurisdiction, placeLabel } from '../../shared/lib/data-location'

describe('data location', () => {
  it('only ever reads an exact "eu" as the EU', () => {
    expect(parseDataJurisdiction('eu')).toBe('eu')
    expect(parseDataJurisdiction(' EU ')).toBe('eu')
    for (const value of ['', 'weur', 'us', 'true', null, undefined, true, 1]) expect(parseDataJurisdiction(value)).toBeNull()
  })

  it('tells "not in the EU" apart from "not known"', () => {
    const locations = { controlPlane: null, pools: { eu1: 'eu' as const, main: null } }
    expect(locationOf(locations, 'eu1')).toBe('eu')
    expect(locationOf(locations, 'main')).toBeNull()
    expect(locationOf(locations, null)).toBeNull()
    expect(locationOf(locations, 'unreachable')).toBeUndefined()
    expect(locationOf(null, null)).toBeUndefined()
  })

  it('marks only EU places in lists', () => {
    expect(placeLabel('Pool: eu1', 'eu')).toBe('Pool: eu1 (EU)')
    expect(placeLabel('Pool: main', null)).toBe('Pool: main')
    expect(placeLabel('Pool: main', undefined)).toBe('Pool: main')
  })
})

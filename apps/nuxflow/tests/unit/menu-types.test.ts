import { describe, it, expect } from 'vitest'
import { hiddenPageReason } from '../../shared/lib/menu-types'

describe('hiddenPageReason()', () => {
  const page = { path: '/a', title: 'A', status: 'published', visibility: 'public' } as const
  it('says nothing for a page the site shows', () => {
    expect(hiddenPageReason(page)).toBeNull()
  })
  it('explains deleted, unpublished and non-public pages', () => {
    expect(hiddenPageReason(undefined)).toMatch(/deleted/)
    expect(hiddenPageReason({ ...page, status: 'draft' })).toMatch(/until published \(draft\)/)
    expect(hiddenPageReason({ ...page, visibility: 'members' })).toMatch(/isn't public/)
  })
})

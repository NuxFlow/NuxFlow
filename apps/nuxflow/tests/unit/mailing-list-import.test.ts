import { describe, it, expect } from 'vitest'
import { parsePeopleList } from '../../shared/lib/mailing-list-import'

describe('parsePeopleList', () => {
  it('reads addresses alone, with a name either side, and skips a header row', () => {
    expect(parsePeopleList('Email,First name\nann@example.com,Ann\nBob,BOB@example.com\ncat@example.com\n\n')).toEqual([
      { email: 'ann@example.com', name: 'Ann' },
      { email: 'bob@example.com', name: 'Bob' },
      { email: 'cat@example.com', name: null },
    ])
  })

  it('handles quoted cells, tabs and semicolons', () => {
    expect(parsePeopleList('"Smith, Dan","dan@example.com"')).toEqual([{ email: 'dan@example.com', name: 'Smith, Dan' }])
    expect(parsePeopleList('eve@example.com\tEve')).toEqual([{ email: 'eve@example.com', name: 'Eve' }])
    expect(parsePeopleList('fay@example.com;Fay')).toEqual([{ email: 'fay@example.com', name: 'Fay' }])
  })
})

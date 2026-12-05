import { describe, it, expect } from 'vitest'
import { parseEmailList } from '../../shared/lib/team-types'
import { roleWithArticle } from '@nuxflow/db/roles'

describe('parseEmailList', () => {
  it('reads lines, commas and mail-client forms, lower-cased and once each', () => {
    expect(parseEmailList('Jane Smith <Jane@Example.com>, sam@example.com\n\nsam@example.com; "Pat" <pat@example.org>'))
      .toEqual(['jane@example.com', 'sam@example.com', 'pat@example.org'])
  })

  it('ignores words that aren\'t addresses', () => {
    expect(parseEmailList('hello there')).toEqual([])
  })
})

describe('roleWithArticle', () => {
  it('picks a or an', () => {
    expect(roleWithArticle('editor')).toBe('an Editor')
    expect(roleWithArticle('admin')).toBe('an Admin')
    expect(roleWithArticle('viewer')).toBe('a Viewer')
    expect(roleWithArticle('member')).toBe('a Member')
  })
})

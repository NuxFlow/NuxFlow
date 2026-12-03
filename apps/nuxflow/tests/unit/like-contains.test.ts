import { describe, expect, it } from 'vitest'
import { likeContainsPattern } from '../../server/utils/db-helpers'

describe('likeContainsPattern', () => {
  it('wraps text in % and escapes LIKE wildcards and the escape character', () => {
    expect(likeContainsPattern('hello')).toBe('%hello%')
    expect(likeContainsPattern('my_file 100%')).toBe(String.raw`%my\_file 100\%%`)
    expect(likeContainsPattern(String.raw`a\b`)).toBe(String.raw`%a\\b%`)
  })
})

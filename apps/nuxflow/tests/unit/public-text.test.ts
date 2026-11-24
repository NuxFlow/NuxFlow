import { describe, it, expect } from 'vitest'
import { PUBLIC_TEXT_EN, publicText, publicTextFor } from '../../shared/lib/public-text'
import { SITE_LANGUAGES } from '../../shared/lib/site-locale'
import { formatDate } from '../../app/utils/format'

describe('public text', () => {
  it('has every string, with its placeholders, in every site language', () => {
    const keys = Object.keys(PUBLIC_TEXT_EN) as (keyof typeof PUBLIC_TEXT_EN)[]
    for (const { value } of SITE_LANGUAGES) {
      const text = publicTextFor(value)
      expect(Object.keys(text).sort(), value).toEqual([...keys].sort())
      for (const key of keys) {
        const wanted = PUBLIC_TEXT_EN[key].match(/\{\w+\}/g) ?? []
        expect(text[key].match(/\{\w+\}/g) ?? [], `${value}.${key}`).toEqual(wanted)
        if (value !== 'en') expect(text[key].trim(), `${value}.${key}`).not.toBe('')
      }
    }
  })

  it('falls back to the base language, then English, and fills in values', () => {
    expect(publicText('pt-BR', 'readMore')).toBe(publicText('pt', 'readMore'))
    expect(publicText('xx', 'readMore')).toBe('Read more →')
    expect(publicText('es', 'minRead', { n: 4 })).toBe('4 min de lectura')
    expect(publicText(null, 'noMatches', { q: 'tea' })).toBe('No exact matches for “tea”.')
  })
})

describe('formatDate', () => {
  it('writes the date in the given language, the same everywhere (UTC)', () => {
    expect(formatDate('2026-03-05T23:30:00Z')).toBe('March 5, 2026')
    expect(formatDate('2026-03-05T23:30:00Z', '—', 'es')).toBe('5 de marzo de 2026')
    expect(formatDate('2026-03-05T23:30:00Z', '—', 'not a locale!')).toBe('March 5, 2026')
  })
})

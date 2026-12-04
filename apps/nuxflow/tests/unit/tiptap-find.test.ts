import { describe, it, expect } from 'vitest'
import { getSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { filterSlashItems, findMatches, slashQuery } from '../../app/utils/tiptap-find'

const schema = getSchema([StarterKit])
const doc = (json: object) => schema.nodeFromJSON(json)
const text = (t: string, marks?: object[]) => ({ type: 'text', text: t, ...(marks ? { marks } : {}) })
const p = (...content: object[]) => ({ type: 'paragraph', content })

describe('findMatches', () => {
  const d = doc({ type: 'doc', content: [
    p(text('The cat and the '), text('Cat', [{ type: 'bold' }]), text('alogue')),
    { type: 'heading', attrs: { level: 2 }, content: [text('cat')] },
  ] })

  it('finds every match, across bold and plain text, ignoring case by default', () => {
    const found = findMatches(d, 'cat')
    expect(found).toHaveLength(3)
    expect(found.map(r => d.textBetween(r.from, r.to))).toEqual(['cat', 'Cat', 'cat'])
  })

  it('honours Match case', () => {
    expect(findMatches(d, 'Cat', true).map(r => d.textBetween(r.from, r.to))).toEqual(['Cat'])
  })

  it('never matches across two paragraphs, and finds nothing for an empty search', () => {
    expect(findMatches(d, 'aloguecat')).toEqual([])
    expect(findMatches(d, '')).toEqual([])
  })
})

describe('the "/" menu', () => {
  it('opens only for a slash at the start of the line', () => {
    expect(slashQuery('/')).toBe('')
    expect(slashQuery('/hea')).toBe('hea')
    expect(slashQuery('/bullet li')).toBe('bullet li')
    expect(slashQuery('and/or')).toBeNull()
    expect(slashQuery('/ ')).toBeNull()
    expect(slashQuery('https://x')).toBeNull()
  })

  it('lists names that start with the query first, then keyword matches', () => {
    expect(filterSlashItems('').length).toBeGreaterThan(10)
    expect(filterSlashItems('h').map(i => i.id).slice(0, 1)).toEqual(['heading'])
    expect(filterSlashItems('h3').map(i => i.id)).toEqual(['subheading'])
    expect(filterSlashItems('youtube').map(i => i.id)).toEqual(['video'])
    expect(filterSlashItems('zzz')).toEqual([])
  })
})

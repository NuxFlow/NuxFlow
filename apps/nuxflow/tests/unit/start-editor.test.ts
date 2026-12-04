import { describe, it, expect } from 'vitest'
import { startEditorFor } from '../../shared/lib/content-type-types'

describe('startEditorFor', () => {
  it('starts pages in Canvas and everything else in the writing editor by default', () => {
    expect(startEditorFor('page', null)).toBe('canvas')
    expect(startEditorFor('post', { fields: [] })).toBe('text')
    expect(startEditorFor('property', undefined)).toBe('text')
  })

  it('follows the type’s own choice', () => {
    expect(startEditorFor('page', { startEditor: 'text' })).toBe('text')
    expect(startEditorFor('post', { startEditor: 'canvas' })).toBe('canvas')
  })

  it('ignores a stored value it does not know', () => {
    expect(startEditorFor('post', { startEditor: 'word' })).toBe('text')
    expect(startEditorFor('page', 'canvas')).toBe('canvas')
  })
})

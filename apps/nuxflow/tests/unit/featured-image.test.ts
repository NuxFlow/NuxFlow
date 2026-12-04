import { describe, it, expect } from 'vitest'
import { featuredImagePosition, parseFeaturedImage } from '../../shared/lib/featured-image'

describe('parseFeaturedImage', () => {
  it('reads the settings object, the featuredImage object or json_extract text', () => {
    const want = { alt: 'A red door', focalX: 30, focalY: 70 }
    expect(parseFeaturedImage({ access: 'public', featuredImage: { alt: ' A red door ', focalX: 30, focalY: 70 } })).toEqual(want)
    expect(parseFeaturedImage({ alt: 'A red door', focalX: 30, focalY: 70 })).toEqual(want)
    expect(parseFeaturedImage('{"alt":"A red door","focalX":30,"focalY":70}')).toEqual(want)
  })

  it('is empty for nothing or nonsense, and keeps a focal point only when both halves are there', () => {
    const none = { alt: '', focalX: null, focalY: null }
    expect(parseFeaturedImage(null)).toEqual(none)
    expect(parseFeaturedImage('not json')).toEqual(none)
    expect(parseFeaturedImage({ featuredImage: { focalX: 10 } })).toEqual(none)
    expect(parseFeaturedImage({ featuredImage: { focalX: 150, focalY: -5 } })).toMatchObject({ focalX: 100, focalY: 0 })
  })

  it('gives a CSS position only for a set focal point', () => {
    expect(featuredImagePosition({ alt: '', focalX: 30, focalY: 70 })).toBe('30% 70%')
    expect(featuredImagePosition({ alt: '', focalX: null, focalY: null })).toBeNull()
  })
})

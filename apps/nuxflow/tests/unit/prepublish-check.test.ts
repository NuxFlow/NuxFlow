import { describe, it, expect } from 'vitest'
import { imagesWithoutAlt, prePublishProblems, type CheckedField } from '../../app/utils/prepublish-check'

const blockFields = (type: string): CheckedField[] | undefined => ({
  'canvas-image': [{ key: 'src', type: 'image', altKey: 'alt' }, { key: 'alt', type: 'text' }],
  'canvas-gallery': [{ key: 'images', type: 'images' }],
  'canvas-columns': [],
} as Record<string, CheckedField[]>)[type]

const doc = (...content: unknown[]) => ({ type: 'doc', content })
const para = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] })

describe('pre-publish check (audit F5)', () => {
  it('finds nothing on a complete post', () => {
    expect(prePublishProblems({
      content: doc(para('Hello'), { type: 'image', attrs: { src: '/a.jpg', alt: 'A cat' } }),
      seoDescription: 'About cats', excerpt: '', ogImage: '/a.jpg', fieldDefs: [], fields: {}, blockFields,
    })).toEqual([])
  })

  it('warns about a product price of 0 (QA GAP-015)', () => {
    const base = { content: doc(para('Hello')), seoDescription: 'x', excerpt: '', ogImage: '/a.jpg', fieldDefs: [], fields: {}, blockFields }
    expect(prePublishProblems({ ...base, variantPrices: [0] })).toEqual(['The price is 0, so it will be free to buy.'])
    expect(prePublishProblems({ ...base, variantPrices: [500, 0] })).toEqual(['1 option has a price of 0, so it will be free to buy.'])
    expect(prePublishProblems({ ...base, variantPrices: [500] })).toEqual([])
  })

  it('lists an empty body, no description, no featured image and empty required fields', () => {
    const problems = prePublishProblems({
      content: doc({ type: 'paragraph' }),
      seoDescription: ' ', excerpt: '', ogImage: '',
      fieldDefs: [{ key: 'price', label: 'Price', type: 'number', required: true }, { key: 'beds', label: 'Beds', type: 'number' }],
      fields: { price: null },
      blockFields,
    })
    expect(problems).toHaveLength(4)
    expect(problems[0]).toContain('no content')
    expect(problems[3]).toBe('"Price" is required and empty.')
  })

  it('counts images without alt text in posts and Canvas pages, nested blocks included', () => {
    expect(imagesWithoutAlt(doc(para('x'), { type: 'image', attrs: { src: '/a.jpg', alt: '' } }, { type: 'image', attrs: { src: '/b.jpg', alt: 'B' } }), blockFields)).toBe(1)
    const canvas = {
      type: 'canvas',
      blocks: [
        { id: '1', type: 'canvas-image', props: { src: { url: '/a.jpg' }, alt: '' } },
        { id: '2', type: 'canvas-image', props: { src: '', alt: '' } }, // no image: nothing to describe
        { id: '3', type: 'canvas-columns', props: {}, children: { col1: [
          { id: '4', type: 'canvas-gallery', props: { images: JSON.stringify([{ url: '/x.jpg', alt: '' }, { url: '/y.jpg', alt: 'Y' }]) } },
        ] } },
      ],
    }
    expect(imagesWithoutAlt(canvas, blockFields)).toBe(2)
    // A Canvas page isn't asked for a featured image.
    expect(prePublishProblems({ content: canvas, seoDescription: 'x', excerpt: '', ogImage: '', fieldDefs: [], fields: {}, blockFields }))
      .toEqual(['2 images have no alt text (a description for people who can\'t see them, and for search engines).'])
  })
})

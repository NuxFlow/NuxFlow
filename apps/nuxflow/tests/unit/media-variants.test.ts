import { describe, it, expect } from 'vitest'
import { mediaThumbUrl } from '../../shared/lib/media-types'
import { extractImageUrlsFromContent, extractVariantFiles, toPublicVariants } from '../../server/utils/media-variants'

describe('media-variants helpers', () => {
  it('mediaThumbUrl picks the smallest available variant and falls back to original', () => {
    expect(mediaThumbUrl({ url: '/_nuxflow/media/s/a.jpg', variants: null })).toBe('/_nuxflow/media/s/a.jpg')
    expect(mediaThumbUrl({ url: '/_nuxflow/media/s/a.jpg', variants: {} })).toBe('/_nuxflow/media/s/a.jpg')
    expect(mediaThumbUrl({
      url: '/_nuxflow/media/s/a.jpg',
      variants: {
        1600: { key: 's/a-1600w.webp', url: '/_nuxflow/media/s/a-1600w.webp' },
        400: { key: 's/a-400w.webp', url: '/_nuxflow/media/s/a-400w.webp' },
        960: { key: 's/a-960w.webp', url: '/_nuxflow/media/s/a-960w.webp' },
      },
    })).toBe('/_nuxflow/media/s/a-400w.webp')
  })

  it('extractVariantFiles only accepts allowed widths and valid image MIME types', () => {
    const fd = new FormData()
    fd.append('variant_400', new File([new Uint8Array([1, 2, 3])], 'a-400w.webp', { type: 'image/webp' }))
    fd.append('variant_960', new File([new Uint8Array([4, 5, 6])], 'a-960w.jpg', { type: 'image/jpeg' }))
    fd.append('variant_1600', new File([new Uint8Array([7, 8])], 'bad.svg', { type: 'image/svg+xml' }))
    fd.append('variant_500', new File([new Uint8Array([9])], 'ignored.webp', { type: 'image/webp' }))

    const extracted = extractVariantFiles(fd)
    expect(extracted.map(v => v.width)).toEqual([400, 960])
    expect(extracted.map(v => v.mimeType)).toEqual(['image/webp', 'image/jpeg'])
  })

  it('toPublicVariants maps stored entries to compact width->url map', () => {
    expect(toPublicVariants(null)).toBeNull()
    expect(toPublicVariants({})).toBeNull()
    expect(toPublicVariants({
      400: { key: 's/1-400w.webp', url: '/_nuxflow/media/s/1-400w.webp', size: 1200 },
      960: { key: 's/1-960w.webp', url: '/_nuxflow/media/s/1-960w.webp', size: 4200 },
    })).toEqual({
      400: '/_nuxflow/media/s/1-400w.webp',
      960: '/_nuxflow/media/s/1-960w.webp',
    })
  })

  it('extractImageUrlsFromContent collects URLs from Canvas blocks, HTML, and extras while skipping data URIs', () => {
    const canvasContent = {
      type: 'canvas',
      blocks: [
        {
          type: 'canvas-image',
          props: { src: { url: '/_nuxflow/media/s1/hero.jpg', width: 2000, height: 1000 } },
        },
        {
          type: 'canvas-gallery',
          props: {
            images: JSON.stringify([
              { url: '/_nuxflow/media/s1/g1.jpg' },
              { url: 'data:image/png;base64,AAA' },
            ]),
          },
        },
      ],
    }
    const urls = extractImageUrlsFromContent(canvasContent, ['/_nuxflow/media/s1/og.jpg', null])
    expect(urls.sort()).toEqual([
      '/_nuxflow/media/s1/g1.jpg',
      '/_nuxflow/media/s1/hero.jpg',
      '/_nuxflow/media/s1/og.jpg',
    ])

    const htmlUrls = extractImageUrlsFromContent({ type: 'tiptap', html: '<p><img src="/_nuxflow/media/s1/inline.png" alt="x"></p>' })
    expect(htmlUrls).toEqual(['/_nuxflow/media/s1/inline.png'])
  })
})

import { describe, it, expect } from 'vitest'
import {
  clampEmbedHeight,
  countWordsAndReadingTime,
  deriveImageAltText,
  isSafeEmbedUrl,
} from '../../shared/lib/editor-helpers'

describe('editor-helpers', () => {
  describe('deriveImageAltText', () => {
    it('formats meaningful filenames into readable alt text', () => {
      expect(deriveImageAltText('coffee-shop-interior.jpg')).toBe('Coffee shop interior')
      expect(deriveImageAltText('my_product_photo_v2.webp')).toBe('My product photo v2')
      expect(deriveImageAltText('/tmp/uploads/hero-banner.png')).toBe('Hero banner')
    })

    it('falls back for empty or generic clipboard filenames', () => {
      expect(deriveImageAltText('')).toBe('Pasted image')
      expect(deriveImageAltText(null)).toBe('Pasted image')
      expect(deriveImageAltText('image.png')).toBe('Pasted image')
      expect(deriveImageAltText('Screenshot_2026.png')).toBe('Pasted image')
      expect(deriveImageAltText('IMG_1234.JPG')).toBe('Pasted image')
      expect(deriveImageAltText('DSC0042.jpeg', 'Uploaded photo')).toBe('Uploaded photo')
    })
  })

  describe('countWordsAndReadingTime', () => {
    it('returns zeros for empty or whitespace text', () => {
      expect(countWordsAndReadingTime('')).toEqual({ words: 0, characters: 0, readingMinutes: 0 })
      expect(countWordsAndReadingTime('   \n\t  ')).toEqual({ words: 0, characters: 7, readingMinutes: 0 })
    })

    it('counts words and rounds reading time up to at least 1 minute', () => {
      expect(countWordsAndReadingTime('Hello world')).toEqual({ words: 2, characters: 11, readingMinutes: 1 })
      const longText = Array.from({ length: 450 }, () => 'word').join(' ')
      expect(countWordsAndReadingTime(longText).words).toBe(450)
      expect(countWordsAndReadingTime(longText).readingMinutes).toBe(3)
    })
  })

  describe('isSafeEmbedUrl', () => {
    it('accepts public https URLs', () => {
      expect(isSafeEmbedUrl('https://open.spotify.com/embed/track/123')).toBe(true)
      expect(isSafeEmbedUrl('https://www.figma.com/embed?url=abc')).toBe(true)
    })

    it('rejects non-https, javascript, localhost, and private IP URLs', () => {
      expect(isSafeEmbedUrl('http://example.com/embed')).toBe(false)
      expect(isSafeEmbedUrl('javascript:alert(1)')).toBe(false)
      expect(isSafeEmbedUrl('data:text/html,<script>alert(1)</script>')).toBe(false)
      expect(isSafeEmbedUrl('https://localhost:8787/test')).toBe(false)
      expect(isSafeEmbedUrl('https://127.0.0.1/test')).toBe(false)
      expect(isSafeEmbedUrl('https://192.168.1.1/test')).toBe(false)
      expect(isSafeEmbedUrl('https://10.0.0.1/test')).toBe(false)
      expect(isSafeEmbedUrl('')).toBe(false)
    })
  })

  describe('clampEmbedHeight', () => {
    it('clamps values to 120..1200 and falls back on NaN', () => {
      expect(clampEmbedHeight(400)).toBe(400)
      expect(clampEmbedHeight(50)).toBe(120)
      expect(clampEmbedHeight(2500)).toBe(1200)
      expect(clampEmbedHeight('invalid')).toBe(400)
    })
  })
})

describe('demotePastedH1 (audit B15)', () => {
  it('turns pasted heading 1s into heading 2s and leaves the rest', async () => {
    const { demotePastedH1 } = await import('../../app/utils/tiptap-extensions')
    expect(demotePastedH1('<h1 class="x">Title</h1><H1>Two</H1><h2>Keep</h2><h10>no</h10>'))
      .toBe('<h2 class="x">Title</h2><h2>Two</h2><h2>Keep</h2><h10>no</h10>')
  })
})

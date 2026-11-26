import { describe, it, expect } from 'vitest'
import { diffCanvasBlocks, diffLines, diffSnapshots, extractReadableLines } from '../../shared/lib/revision-diff'

describe('revision-diff helpers', () => {
  it('extractReadableLines reads TipTap headings, paragraphs, lists, and images', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Intro' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'Hello world' }] },
        {
          type: 'bulletList',
          content: [
            { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Item A' }] }] },
          ],
        },
        { type: 'image', attrs: { src: '/a.jpg', alt: 'Sunset' } },
      ],
    }
    expect(extractReadableLines(doc)).toEqual(['## Intro', 'Hello world', '• Item A', '[Image (Sunset)]'])
  })

  it('diffLines identifies added, removed, and unchanged lines', () => {
    const diff = diffLines(['Line 1', 'Old line', 'Line 3'], ['Line 1', 'New line', 'Line 3', 'Line 4'])
    expect(diff).toEqual([
      { type: 'same', text: 'Line 1' },
      { type: 'removed', text: 'Old line' },
      { type: 'added', text: 'New line' },
      { type: 'same', text: 'Line 3' },
      { type: 'added', text: 'Line 4' },
    ])
  })

  it('diffCanvasBlocks detects added, removed, edited, and reordered blocks', () => {
    const before = {
      type: 'canvas',
      blocks: [
        { id: 'b1', type: 'canvas-hero', props: { heading: 'Welcome' } },
        { id: 'b2', type: 'canvas-text', props: { text: 'Old' } },
        { id: 'b3', type: 'canvas-cta', props: { title: 'Sign up' } },
      ],
    }
    const after = {
      type: 'canvas',
      blocks: [
        { id: 'b1', type: 'canvas-hero', props: { heading: 'Welcome back' } },
        { id: 'b4', type: 'canvas-gallery', props: {} },
      ],
    }
    const diffs = diffCanvasBlocks(before, after)
    expect(diffs.find(d => d.type === 'removed' && d.blockType === 'canvas-text')).toBeTruthy()
    expect(diffs.find(d => d.type === 'removed' && d.blockType === 'canvas-cta')).toBeTruthy()
    expect(diffs.find(d => d.type === 'changed' && d.blockType === 'canvas-hero')?.changedKeys).toEqual(['heading'])
    expect(diffs.find(d => d.type === 'added' && d.blockType === 'canvas-gallery')).toBeTruthy()
  })

  it('diffSnapshots compares only changed metadata fields and ignores passwordHash', () => {
    const diffs = diffSnapshots(
      { seoTitle: 'Old SEO', excerpt: 'Same', settings: { access: 'password', passwordHash: 'hash-old' } },
      { seoTitle: 'New SEO', excerpt: 'Same', settings: { access: 'password', passwordHash: 'hash-new' } },
      ['News'],
      ['News', 'Featured'],
    )
    expect(diffs.map(d => d.field)).toEqual(['seoTitle', 'terms'])
    expect(diffs[0]).toMatchObject({ before: 'Old SEO', after: 'New SEO' })
    expect(diffs[1]).toMatchObject({ before: 'News', after: 'Featured, News' })
  })
})

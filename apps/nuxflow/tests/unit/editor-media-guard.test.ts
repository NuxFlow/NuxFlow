import { describe, expect, it } from 'vitest'
import { autosaveWouldDropMedia, countMediaNodes } from '../../app/utils/editor-media-guard'

const doc = (...content: unknown[]) => ({ type: 'doc', content })
const p = (...content: unknown[]) => ({ type: 'paragraph', content })
const img = { type: 'image', attrs: { src: '/a.jpg' } }

describe('autosave media guard (QA BUG-006)', () => {
  it('counts pictures, videos and sound clips at any depth', () => {
    expect(countMediaNodes(doc(img, p({ type: 'text', text: 'hi' }, img), { type: 'video' }, { type: 'audio' }))).toBe(4)
    expect(countMediaNodes(null)).toBe(0)
    expect(countMediaNodes({ type: 'canvas', blocks: [{ type: 'canvas-image' }] })).toBe(0)
  })

  it('holds back an autosave that would lose a picture, not one that adds text', () => {
    expect(autosaveWouldDropMedia(doc(p({ type: 'text', text: 'more words' })), doc(img))).toBe(true)
    expect(autosaveWouldDropMedia(doc(img, p({ type: 'text', text: 'more words' })), doc(img))).toBe(false)
    expect(autosaveWouldDropMedia(doc(img, img), doc(img))).toBe(false)
  })
})

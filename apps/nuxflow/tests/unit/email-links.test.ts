import { describe, it, expect } from 'vitest'
import { getSchema } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { EditorState } from '@tiptap/pm/state'
import { history, undo } from '@tiptap/pm/history'
import { emailLinksPlugin } from '../../../../packages/canvas/src/editor/email-links'

const schema = getSchema([StarterKit])

/** "Write to [text](href) now." — the link's text starts at position 10. */
const START = 10
function open(text: string, href: string, extra: object[] = []) {
  return EditorState.create({
    doc: schema.nodeFromJSON({
      type: 'doc',
      content: [{ type: 'paragraph', content: [
        { type: 'text', text: 'Write to ' },
        { type: 'text', text, marks: [{ type: 'link', attrs: { href } }] },
        ...extra,
        { type: 'text', text: ' now.' },
      ] }],
    }),
    plugins: [history(), emailLinksPlugin()],
  })
}

const link = schema.marks.link!
/** Replace part of the link's text, as typing over it does. */
function retype(state: EditorState, old: string, now: string) {
  const at = START + state.doc.textContent.slice(START - 1).indexOf(old)
  return state.apply(state.tr.insertText(now, at, at + old.length))
}
function typeSlowly(state: EditorState, at: number, text: string, marks = state.doc.resolve(at).marks()) {
  for (const ch of text) {
    state = state.apply(state.tr.insert(at++, schema.text(ch, marks)))
    marks = state.doc.nodeAt(at - 1)!.marks
  }
  return state
}
function links(state: EditorState) {
  const found: [string, string][] = []
  state.doc.descendants((n) => {
    const m = link.isInSet(n.marks)
    if (m) found.push([n.text!, m.attrs.href])
  })
  return found
}

describe('email links follow their text', () => {
  it('changes the address when the text is replaced', () => {
    const s = retype(open('privacy@nuxflow.dev', 'mailto:privacy@nuxflow.dev'), 'nuxflow', 'nuxpilot')
    expect(links(s)).toEqual([['privacy@nuxpilot.dev', 'mailto:privacy@nuxpilot.dev']])
  })

  it('catches up after a half-typed address', () => {
    let s = retype(open('me@old.com', 'mailto:me@old.com'), 'old.com', '')
    expect(links(s)).toEqual([['me@', 'mailto:me@old.com']])
    s = typeSlowly(s, START + 3, 'new.org')
    expect(links(s)).toEqual([['me@new.org', 'mailto:me@new.org']])
  })

  it('follows a link whose whole text was deleted and typed again', () => {
    let s = open('me@old.com', 'mailto:me@old.com')
    const marks = s.doc.resolve(START + 1).marks()
    s = retype(s, 'me@old.com', '')
    s = typeSlowly(s, START, 'me@new.org', marks)
    expect(links(s)).toEqual([['me@new.org', 'mailto:me@new.org']])
  })

  it('keeps a ?subject= and the link\'s other settings', () => {
    let s = open('me@old.com', 'mailto:me@old.com?subject=Hi')
    s = s.apply(s.tr.addMark(START, START + 10, link.create({ href: 'mailto:me@old.com?subject=Hi', target: '_blank' })))
    s = retype(s, 'old', 'new')
    expect(links(s)).toEqual([['me@new.com', 'mailto:me@new.com?subject=Hi']])
    expect(link.isInSet(s.doc.nodeAt(START)!.marks)!.attrs.target).toBe('_blank')
  })

  it('leaves the address alone when the text becomes words', () => {
    const s = retype(open('me@old.com', 'mailto:me@old.com'), 'me@old.com', 'Email us')
    expect(links(s)).toEqual([['Email us', 'mailto:me@old.com']])
  })

  it('leaves links that never matched their text alone', () => {
    expect(links(retype(open('Email us', 'mailto:me@old.com'), 'Email us', 'you@new.com')))
      .toEqual([['you@new.com', 'mailto:me@old.com']])
    expect(links(retype(open('a@b.com', 'https://b.com'), 'a@b', 'a@c')))
      .toEqual([['a@c.com', 'https://b.com']])
  })

  it('stops following a link once its address is set by hand', () => {
    let s = open('me@old.com', 'mailto:me@old.com')
    s = s.apply(s.tr.addMark(START, START + 10, link.create({ href: 'mailto:team@old.com' })))
    s = retype(s, 'old', 'new')
    expect(links(s)).toEqual([['me@new.com', 'mailto:team@old.com']])
  })

  it('treats a partly bold address as one link', () => {
    let s = open('me@old.com', 'mailto:me@old.com')
    s = s.apply(s.tr.addMark(START, START + 2, schema.marks.bold!.create()))
    s = retype(s, 'old', 'new')
    expect(links(s)).toEqual([['me', 'mailto:me@new.com'], ['@new.com', 'mailto:me@new.com']])
  })

  it('undoes the text and the address together, and still follows afterwards', () => {
    let s = retype(open('me@old.com', 'mailto:me@old.com'), 'old', 'new')
    undo(s, (tr) => { s = s.apply(tr) })
    expect(links(s)).toEqual([['me@old.com', 'mailto:me@old.com']])
    expect(links(retype(s, 'old', 'third'))).toEqual([['me@third.com', 'mailto:me@third.com']])
  })

  it('changes nothing when the whole content is swapped', () => {
    const s = open('me@old.com', 'mailto:me@old.com')
    const other = open('you@new.com', 'mailto:me@old.com').doc
    const swapped = s.apply(s.tr.replaceWith(0, s.doc.content.size, other.content).setMeta('preventUpdate', true))
    expect(links(swapped)).toEqual([['you@new.com', 'mailto:me@old.com']])
  })
})

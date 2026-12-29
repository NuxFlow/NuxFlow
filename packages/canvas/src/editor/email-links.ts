import { Extension } from '@tiptap/vue-3'
import type { Mark, Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state'

/**
 * Keeps an email link pointing at the address people read. When a link's text is its own
 * address (hello@a.com → mailto:hello@a.com), changing that text changes the link too.
 * Without this the page showed the new address and still wrote to the old one.
 *
 * Only links that matched to start with are followed: "Email us" → mailto:… keeps its address
 * whatever is typed, and so does a link whose address was set by hand to something else.
 */

/** One email link's place in the text. */
interface EmailLink {
  from: number
  to: number
}
interface EmailLinkRun extends EmailLink {
  text: string
  mark: Mark
}

const EMAIL_RE = /^[\w.+'-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/i
const MAILTO_RE = /^mailto:([^?]*)(\?.*)?$/i

function mailtoAddress(href: unknown): string | null {
  const raw = typeof href === 'string' ? MAILTO_RE.exec(href)?.[1] : undefined
  if (raw === undefined) return null
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/** The link's href with its address swapped (any ?subject=… kept). */
function withAddress(href: string, address: string): string {
  return `mailto:${address}${MAILTO_RE.exec(href)?.[2] ?? ''}`
}

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** Every mailto: link in the document. Text that is partly bold is several nodes, one link. */
function emailLinkRuns(doc: ProseMirrorNode): EmailLinkRun[] {
  const runs: EmailLinkRun[] = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true
    node.forEach((child, offset) => {
      const mark = child.marks.find(m => m.type.name === 'link')
      if (!mark || mailtoAddress(mark.attrs.href) === null) return
      const from = pos + 1 + offset
      const last = runs.at(-1)
      if (last && last.to === from && last.mark.eq(mark)) {
        last.to += child.nodeSize
        last.text += child.text ?? ' '
      } else {
        runs.push({ from, to: from + child.nodeSize, text: child.text ?? ' ', mark })
      }
    })
    return false
  })
  return runs
}

const isInStep = (run: EmailLinkRun) => sameAddress(run.text, mailtoAddress(run.mark.attrs.href) ?? '')

/** The one run at a followed link's place, or undefined (link removed, or split in two). */
function runAt(runs: EmailLinkRun[], link: EmailLink): EmailLinkRun | undefined {
  const found = runs.filter(r => r.from <= link.to && r.to >= link.from)
  return found.length === 1 ? found[0] : undefined
}

export const emailLinksKey = new PluginKey<EmailLink[]>('nuxflowEmailLinks')

function followedAfter(tr: Transaction, followed: EmailLink[]): EmailLink[] {
  const runs = emailLinkRuns(tr.doc)
  const next: EmailLink[] = runs.filter(isInStep).map(({ from, to }) => ({ from, to }))
  // The whole content was swapped (a restored revision, AI text): nothing carries over.
  // setContent() always sets this meta, to true or false.
  if (tr.getMeta('preventUpdate') !== undefined) return next
  for (const link of followed) {
    // Half-typed addresses don't match for a while, so a followed link stays followed.
    const from = tr.mapping.map(link.from, -1)
    const to = tr.mapping.map(link.to, 1)
    const run = runAt(runs, { from, to })
    if (run) {
      if (!next.some(n => n.from === run.from)) next.push({ from: run.from, to: run.to })
    } else if (from === to) {
      // All its text was deleted: the new address may be typed in its place.
      next.push({ from, to })
    }
  }
  return next
}

/** Only marks changed, no text: how the link box sets an address by hand. */
function onlyMarksChanged(tr: Transaction): boolean {
  return tr.docChanged && tr.mapping.maps.every(map => {
    let moved = false
    map.forEach(() => { moved = true })
    return !moved
  })
}

export function emailLinksPlugin(): Plugin<EmailLink[]> {
  return new Plugin<EmailLink[]>({
    key: emailLinksKey,
    state: {
      init: (_config, state) => emailLinkRuns(state.doc).filter(isInStep).map(({ from, to }) => ({ from, to })),
      apply: (tr, followed) => {
        if (!tr.docChanged) return followed
        if (onlyMarksChanged(tr) && !tr.getMeta('history$')) {
          const before = emailLinkRuns(tr.before)
          const after = emailLinkRuns(tr.doc)
          const kept = followed.filter((link) => {
            const was = runAt(before, link)
            const now = runAt(after, link)
            return was?.mark.attrs.href === now?.mark.attrs.href
          })
          return followedAfter(tr, kept)
        }
        return followedAfter(tr, followed)
      },
    },
    appendTransaction(transactions, _oldState, state: EditorState) {
      // Undo and redo put the text and the address back together by themselves.
      if (!transactions.some(t => t.docChanged) || transactions.some(t => t.getMeta('history$'))) return null
      const runs = emailLinkRuns(state.doc)
      const tr = state.tr
      for (const link of emailLinksKey.getState(state) ?? []) {
        const run = runAt(runs, link)
        if (!run || isInStep(run) || !EMAIL_RE.test(run.text)) continue
        const href = withAddress(run.mark.attrs.href as string, run.text)
        tr.addMark(run.from, run.to, run.mark.type.create({ ...run.mark.attrs, href }))
      }
      if (!tr.docChanged) return null
      // addMark() drops the marks waiting for the next typed character (bold, for example).
      return tr.setStoredMarks(state.storedMarks)
    },
  })
}

/** The TipTap extension both rich-text editors load. */
export const EmailLinks = Extension.create({
  name: 'nuxflowEmailLinks',
  addProseMirrorPlugins() {
    return [emailLinksPlugin()]
  },
})

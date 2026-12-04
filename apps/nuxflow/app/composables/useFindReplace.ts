import type { Editor } from '@tiptap/vue-3'
import { findMatches, type TextRange } from '~/utils/tiptap-find'

const ALL = 'nux-find'
const CURRENT = 'nux-find-current'

/**
 * The writing editor's find-and-replace bar (content-editor audit F9). Matches are painted
 * with the CSS Custom Highlight API, so the document and the selection are never touched
 * while looking; browsers without it still move between matches (the current one is
 * scrolled into view).
 */
export function useFindReplace(editor: Ref<Editor | undefined>) {
  const open = ref(false)
  const query = ref('')
  const replacement = ref('')
  const matchCase = ref(false)
  const matches = ref<TextRange[]>([])
  const current = ref(0)
  const findInputRef = ref<HTMLInputElement | null>(null)

  const canHighlight = import.meta.client && typeof CSS !== 'undefined' && 'highlights' in CSS && typeof Highlight !== 'undefined'

  function rangeFor(r: TextRange): Range | null {
    const view = editor.value?.view
    if (!view) return null
    try {
      const start = view.domAtPos(r.from)
      const end = view.domAtPos(r.to)
      const range = document.createRange()
      range.setStart(start.node, start.offset)
      range.setEnd(end.node, end.offset)
      return range
    }
    catch {
      return null
    }
  }

  function paint() {
    if (!canHighlight) return
    CSS.highlights.delete(ALL)
    CSS.highlights.delete(CURRENT)
    if (!open.value || !matches.value.length) return
    const ranges = matches.value.map(rangeFor).filter((r): r is Range => r !== null)
    CSS.highlights.set(ALL, new Highlight(...ranges))
    const cur = matches.value[current.value]
    const curRange = cur ? rangeFor(cur) : null
    if (curRange) CSS.highlights.set(CURRENT, new Highlight(curRange))
  }

  function showCurrent() {
    const cur = matches.value[current.value]
    const range = cur ? rangeFor(cur) : null
    const el = range?.startContainer.nodeType === 1 ? range.startContainer as Element : range?.startContainer.parentElement
    el?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }

  /** Looks again: after typing in the bar or a change to the document. Keeps the current match where it can. */
  function refresh(keepFrom?: number) {
    const e = editor.value
    if (!e || !open.value) {
      matches.value = []
      paint()
      return
    }
    matches.value = findMatches(e.state.doc, query.value, matchCase.value)
    const at = keepFrom ?? matches.value[current.value]?.from ?? 0
    const next = matches.value.findIndex(m => m.from >= at)
    current.value = next === -1 ? 0 : next
    nextTick(paint)
  }

  watch([query, matchCase], () => {
    refresh(0)
    showCurrent()
  })

  function step(by: 1 | -1) {
    const n = matches.value.length
    if (!n) return
    current.value = (current.value + by + n) % n
    paint()
    showCurrent()
  }

  function show() {
    const e = editor.value
    if (!e) return
    const { from, to } = e.state.selection
    // Selected words become the search, as in most editors.
    const selected = from !== to ? e.state.doc.textBetween(from, to, ' ') : ''
    if (selected && !selected.includes('\n') && selected.length <= 100) query.value = selected
    open.value = true
    refresh(from)
    nextTick(() => {
      findInputRef.value?.focus()
      findInputRef.value?.select()
    })
  }

  function close() {
    open.value = false
    matches.value = []
    paint()
    editor.value?.commands.focus()
  }

  function replaceCurrent() {
    const e = editor.value
    const cur = matches.value[current.value]
    if (!e || !cur) return
    const tr = e.state.tr
    if (replacement.value) tr.insertText(replacement.value, cur.from, cur.to)
    else tr.delete(cur.from, cur.to)
    e.view.dispatch(tr)
    refresh(cur.from + replacement.value.length)
  }

  /** Replaces every match in one step, so one Undo puts them all back. */
  function replaceAll(): number {
    const e = editor.value
    if (!e || !matches.value.length) return 0
    const tr = e.state.tr
    for (const m of [...matches.value].reverse()) {
      if (replacement.value) tr.insertText(replacement.value, m.from, m.to)
      else tr.delete(m.from, m.to)
    }
    const count = matches.value.length
    e.view.dispatch(tr)
    refresh(0)
    return count
  }

  onBeforeUnmount(() => {
    if (canHighlight) {
      CSS.highlights.delete(ALL)
      CSS.highlights.delete(CURRENT)
    }
  })

  return { open, query, replacement, matchCase, matches, current, findInputRef, show, close, step, refresh, replaceCurrent, replaceAll }
}

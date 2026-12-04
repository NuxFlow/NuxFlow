import type { Editor } from '@tiptap/vue-3'
import type { Editor as CoreEditor } from '@tiptap/core'
import { filterSlashItems, slashQuery, type SlashItem } from '~/utils/tiptap-find'
import type { EditorKey } from '~/utils/tiptap-extensions'

/**
 * The writing editor's "/" menu (content-editor audit F10): typing "/" at the start of a
 * line lists things to insert; typing more narrows the list; arrows and Enter pick one.
 * The "/word" typed is removed when an item is picked.
 */
export function useSlashMenu(editor: Ref<Editor | undefined>, run: (item: SlashItem, e: Editor) => void) {
  const open = ref(false)
  const items = ref<SlashItem[]>([])
  const active = ref(0)
  const position = ref({ top: 0, left: 0 })
  let range: { from: number, to: number } | null = null
  // Escape closes it until the line changes, so it doesn't pop straight back.
  let dismissedAt: number | null = null

  /** Called after every change and selection move. */
  function update(e: CoreEditor) {
    const { selection } = e.state
    const { $from } = selection
    if (!selection.empty || !$from.parent.isTextblock || $from.parent.type.name !== 'paragraph') return hide()
    const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '￼')
    const q = slashQuery(before)
    if (q === null) {
      dismissedAt = null
      return hide()
    }
    if (dismissedAt === $from.start()) return hide()
    const list = filterSlashItems(q)
    if (!list.length) return hide()
    range = { from: $from.start(), to: $from.pos }
    items.value = list
    if (!open.value || active.value >= list.length) active.value = 0
    const coords = e.view.coordsAtPos($from.pos)
    position.value = { top: coords.bottom + 6, left: coords.left }
    open.value = true
  }

  function hide() {
    open.value = false
    range = null
  }

  function pick(item: SlashItem | undefined) {
    const e = editor.value
    if (!e || !item || !range) return
    const r = range
    hide()
    e.chain().focus().deleteRange(r).run()
    run(item, e)
  }

  /** The editor's key capture: arrows, Enter/Tab and Escape belong to the menu while it's open. */
  function onKey(key: EditorKey): boolean {
    if (!open.value) return false
    const n = items.value.length
    if (key === 'ArrowDown') active.value = (active.value + 1) % n
    else if (key === 'ArrowUp') active.value = (active.value - 1 + n) % n
    else if (key === 'Enter' || key === 'Tab') pick(items.value[active.value])
    else if (key === 'Escape') {
      dismissedAt = range?.from ?? null
      hide()
    }
    else return false
    return true
  }

  return { open, items, active, position, update, hide, pick, onKey }
}

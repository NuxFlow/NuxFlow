import { onBeforeUnmount, onMounted, type Ref } from 'vue'
import type { CanvasBlockData } from '../types'

interface CanvasShortcutsOptions {
  readonly: () => boolean
  /** The editor's own outer element (see onKeydown). */
  editorRoot: Ref<HTMLElement | null>
  showPicker: Ref<boolean>
  selectedId: Ref<string | null>
  selectedBlock: Ref<CanvasBlockData | null>
  selectBlock: (id: string | null) => void
  undo: () => void
  redo: () => void
  duplicateBlock: (id: string) => void
  moveBlock: (id: string, direction: 'up' | 'down') => void
  removeBlock: (id: string) => void
  copySelectedBlock: () => void
  readClipboardBlock: () => CanvasBlockData | null
  pasteBlock: () => void
  /** Ctrl/Cmd+S pressed inside the page frame. */
  onSave: () => void
}

// Duck-typed, not `instanceof HTMLElement`: keys pressed inside the editor's frame come
// from elements of the frame's own window, which another window's HTMLElement rejects.
export function isTextEditingTarget(el: EventTarget | null): boolean {
  const node = el as Partial<HTMLElement> | null
  if (!node || typeof node.tagName !== 'string') return false
  return node.tagName === 'INPUT' || node.tagName === 'TEXTAREA' || node.tagName === 'SELECT' || node.isContentEditable === true
}

function fieldValue(el: EventTarget | null): string | null {
  const node = el as Partial<HTMLInputElement> | null
  if (!node || typeof node.tagName !== 'string') return null
  if (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA') return String(node.value ?? '')
  if (node.isContentEditable) return String(node.textContent ?? '')
  return null
}

function settingsPanelHas(el: EventTarget): boolean {
  const node = el as Partial<HTMLElement>
  return typeof node.closest === 'function' && Boolean(node.closest('[data-testid="canvas-settings-panel"]'))
}

function hasTextSelection(e: KeyboardEvent): boolean {
  const win = e.view ?? window
  return Boolean(win.getSelection?.()?.toString())
}

/**
 * The Canvas editor's keyboard shortcuts: undo/redo, duplicate, copy/paste, delete, move,
 * Escape. Skipped while a text input/textarea/contenteditable has focus, so canvas-level
 * shortcuts never fight a field's own native editing while the user is typing.
 *
 * Listens on the window; keys pressed inside the page frame are handed to `onKeydown` by
 * CanvasFrame. `onFocusIn` goes on the editor's root element.
 */
export function useCanvasShortcuts(opts: CanvasShortcutsOptions) {
  // What each settings field held when it got focus, to tell whether anything was typed since.
  const valueOnFocus = new WeakMap<EventTarget, string>()
  function onFocusIn(e: FocusEvent) {
    const value = fieldValue(e.target)
    if (e.target && value !== null) valueOnFocus.set(e.target, value)
  }
  function isUntouchedField(el: EventTarget | null): boolean {
    if (!el || !settingsPanelHas(el)) return false
    const before = valueOnFocus.get(el)
    return before !== undefined && before === fieldValue(el)
  }

  function onKeydown(e: KeyboardEvent) {
    if (opts.readonly()) return
    const key = e.key.toLowerCase()
    const mod = e.ctrlKey || e.metaKey
    // A key from the page frame arrives from the frame's own window (CanvasFrame re-emits it).
    const fromFrame = Boolean(e.view && e.view !== window)
    const target = e.target as Node | null
    // Keys pressed elsewhere in the admin page (the Publish card, a drop-down, the sidebar)
    // are not for the canvas. Backspace on the Status drop-down used to delete the selected block.
    const inEditor = fromFrame || Boolean(target && opts.editorRoot.value?.contains(target))
    // Nothing focused (e.g. after clicking blank space): shortcuts like undo still work, but
    // never a delete — that needs focus in the page or the editor.
    const nothingFocused = !fromFrame && (target === document.body || target === document.documentElement)
    if (!inEditor && !nothingFocused) return

    const selectedId = opts.selectedId.value

    // Ctrl/Cmd+S works even inside text inputs when focus is in the preview frame
    // (the host page's window listener handles keydowns outside the frame).
    if (mod && key === 's') {
      if (e.view && e.view !== window) {
        e.preventDefault()
        opts.onSave()
      }
      return
    }

    if (e.key === 'Escape') {
      if (opts.showPicker.value) {
        opts.showPicker.value = false
        return
      }
      if (selectedId && !isTextEditingTarget(e.target)) {
        opts.selectBlock(null)
      }
      return
    }

    // Ctrl/Cmd+Z in a settings field nobody has typed in yet: the field has nothing of its own
    // to undo, so take back the last block change. Clicking a block can leave focus in its
    // first field, and Ctrl+Z then looked like it did nothing (QA GAP-010).
    if (mod && key === 'z' && !e.shiftKey && isUntouchedField(e.target)) {
      e.preventDefault()
      opts.undo()
      return
    }

    if (isTextEditingTarget(e.target)) return

    if (mod) {
      if (key === 'z' && e.shiftKey) {
        e.preventDefault()
        opts.redo()
      }
      else if (key === 'z') {
        e.preventDefault()
        opts.undo()
      }
      else if (key === 'y') {
        e.preventDefault()
        opts.redo()
      }
      else if (key === 'd' && selectedId) {
        e.preventDefault()
        opts.duplicateBlock(selectedId)
      }
      else if (key === 'c' && opts.selectedBlock.value && !hasTextSelection(e)) {
        e.preventDefault()
        opts.copySelectedBlock()
      }
      else if (key === 'v' && opts.readClipboardBlock()) {
        e.preventDefault()
        opts.pasteBlock()
      }
      return
    }

    if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId && inEditor) {
      e.preventDefault()
      opts.removeBlock(selectedId)
    }
    else if (e.altKey && e.key === 'ArrowUp' && selectedId) {
      e.preventDefault()
      opts.moveBlock(selectedId, 'up')
    }
    else if (e.altKey && e.key === 'ArrowDown' && selectedId) {
      e.preventDefault()
      opts.moveBlock(selectedId, 'down')
    }
  }

  onMounted(() => window.addEventListener('keydown', onKeydown))
  onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

  return { onKeydown, onFocusIn }
}

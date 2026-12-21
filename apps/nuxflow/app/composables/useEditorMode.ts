import type { ContentTypeInfo } from '#shared/lib/content-type-types'
import { EMPTY_CANVAS, EMPTY_DOC, isEmptyBody, type ContentEditorForm } from '~/utils/content-editor-form'

interface EditorModeOptions {
  form: ContentEditorForm
  isNew: Ref<boolean>
  canEdit: Ref<boolean>
  activeType: Ref<ContentTypeInfo | undefined>
  /** Called before the body is swapped, so a pending autosave doesn't write the switch. */
  beforeSwitch: () => void
}

/** The content editor's Text (TipTap) / Canvas switch. */
export function useEditorMode(opts: EditorModeOptions) {
  const { form, isNew, canEdit, activeType } = opts

  // We must never mount TipTap when content is canvas — TipTap would corrupt the
  // canvas JSON by emitting an empty doc when it fails to parse the canvas format.
  const editorMode = computed<'tiptap' | 'canvas'>(() =>
    (form.content as Record<string, unknown> | null)?.type === 'canvas' ? 'canvas' : 'tiptap',
  )

  // Per-session backups so toggling between modes doesn't destroy content
  const modeBackup: { tiptap?: unknown; canvas?: unknown } = {}

  // Switching editors starts the other kind of body empty (the two formats don't convert), so
  // ask first when there's something to lose. The empty body is never autosaved over the
  // stored one either (see the autosave watch); only an explicit Save writes it.
  async function confirmModeSwitch(target: string): Promise<boolean> {
    if (isEmptyBody(form.content)) return true
    return await useConfirm().confirm({
      title: `Switch to the ${target} editor?`,
      description: "It starts with an empty page: what you have now isn't converted. You can switch back to it until you leave this page, and the empty page isn't saved unless you press Save.",
      confirmLabel: 'Switch',
      color: 'warning',
    })
  }

  async function switchToCanvas() {
    if (editorMode.value === 'canvas' || !canEdit.value) return
    if (!modeBackup.canvas && !await confirmModeSwitch('Canvas')) return
    opts.beforeSwitch()
    modeBackup.tiptap = form.content
    form.content = modeBackup.canvas ?? { ...EMPTY_CANVAS }
  }

  async function switchToTipTap() {
    if (editorMode.value === 'tiptap' || !canEdit.value) return
    if (!modeBackup.tiptap && !await confirmModeSwitch('text')) return
    opts.beforeSwitch()
    modeBackup.canvas = form.content
    form.content = modeBackup.tiptap ?? { ...EMPTY_DOC }
  }

  // A new item opens in its type's editor (Admin → Content types → New items start in; pages
  // default to Canvas). Types load in the browser, so this runs once they arrive, and only
  // while the body is still empty and nobody has picked an editor by hand.
  if (isNew.value && import.meta.client) {
    let applied = false
    watch(activeType, (type) => {
      if (!type || applied) return
      applied = true
      if (type.startEditor === 'canvas' && editorMode.value === 'tiptap' && isEmptyBody(form.content) && !modeBackup.canvas && !modeBackup.tiptap) {
        form.content = { ...EMPTY_CANVAS }
      }
    }, { immediate: true })
  }

  // Ref onto the (dynamically-resolved) Canvas editor so we can flush any
  // in-flight debounced field edit before reading `form.content` — the
  // editor coalesces rapid prop edits for ~120ms (see useCanvas.ts) so a save
  // triggered mid-keystroke doesn't otherwise ship stale content.
  const canvasEditorRef = ref<{ flushPendingProps?: () => void } | null>(null)
  async function flushCanvasEdits() {
    if (editorMode.value !== 'canvas') return
    canvasEditorRef.value?.flushPendingProps?.()
    await nextTick()
  }

  return { editorMode, switchToCanvas, switchToTipTap, canvasEditorRef, flushCanvasEdits }
}

<script setup lang="ts">
import { ref, watch, computed, provide, onMounted, onBeforeUnmount } from 'vue'
import draggable from 'vuedraggable'
import type { AiGenerateRequest, AiPageChange, AiPageEditResponse, CanvasContent, CanvasBlockData } from '../types'
import { isCanvasContent, emptyCanvas } from '../types'
import { isDescendant } from '../tree'
import { useCanvas } from './useCanvas'
import { canvasApiKey, type CanvasApi } from './canvasApi'
import { useCanvasHost, type CanvasTemplateRecord } from '../host'
import CanvasBlock from './CanvasBlock.vue'
import BlockPicker from './BlockPicker.vue'
import SettingsPanel from './SettingsPanel.vue'
import GlobalBlockEditModal from './GlobalBlockEditModal.vue'
import { setGlobalTemplate } from './globalTemplates'
import InsertDivider from './InsertDivider.vue'
import AiGenerateModal from './AiGenerateModal.vue'
import CanvasFrame, { type FrameViewport } from './CanvasFrame.vue'

const props = defineProps<{
  modelValue: unknown
  /** Opens "Change this page with AI" with this instruction (e.g. from the admin AI helper). */
  aiInstruction?: string | null
  /**
   * The person can't change this page (someone else's draft, or view-only access): the page
   * is shown as it looks, with no toolbar actions, block selection, dragging or shortcuts.
   */
  readonly?: boolean
}>()
const emit = defineEmits<{
  'update:modelValue': [value: CanvasContent]
  /** An AI draft is (true) or is no longer (false) waiting for review — the host pauses autosave meanwhile. */
  'ai-review': [active: boolean]
  /** The person kept an AI draft — the host records that the next save was AI-assisted. */
  'ai-kept': [info: { kind: 'generate' | 'edit'; instruction: string; summary: string }]
  /** Ctrl/Cmd+S pressed while focus is inside the Canvas preview frame. */
  'save': []
  /** A block's settings panel opened (true) or closed (false), so the host can make room. */
  'settings-open': [open: boolean]
}>()

const initial = isCanvasContent(props.modelValue) ? props.modelValue : emptyCanvas()

const {
  canvas,
  selectedId,
  selectedBlock,
  selectedDefinition,
  addBlock,
  removeBlock,
  updateBlockProp,
  moveBlock,
  moveBlockTo,
  getMoveTargets,
  duplicateBlock,
  insertBlockClone,
  selectBlock,
  reset,
  replaceContent,
  toJSON,
  undo,
  redo,
  canUndo,
  canRedo,
  recordDiscrete,
  flushPendingProps,
} = useCanvas(initial)

watch(() => Boolean(selectedBlock.value && selectedDefinition.value), open => emit('settings-open', open), { immediate: true })

// Exposed so the host page (e.g. the admin content editor) can flush any
// in-flight debounced field edit before it reads the v-model value to save —
// otherwise a save triggered within the ~120ms debounce window could ship
// content missing the last keystroke(s). See useCanvas.ts's updateBlockProp.
defineExpose({ flushPendingProps, isAiReviewing: () => aiReview.value !== null })

watch(canvas, () => emit('update:modelValue', toJSON()), { deep: true })

watch(() => props.modelValue, (val) => {
  if (isCanvasContent(val) && JSON.stringify(val) !== JSON.stringify(canvas.value)) {
    reset(val)
    // A different document was loaded (e.g. a revision restored) — any AI draft under
    // review belonged to the old one.
    aiReview.value = null
  }
})

// AI generation

const showAiModal = ref(false)
// An instruction handed in by the host, used to prefill the modal the first time it opens.
const startInstruction = ref<string | null>(null)
onMounted(() => {
  if (props.readonly) return
  if (props.aiInstruction?.trim() && canvas.value.blocks.length) {
    startInstruction.value = props.aiInstruction.trim()
    showAiModal.value = true
  }
})

// A generated page lands on the canvas as a preview the editor reviews in place — the
// canvas already renders real blocks, so there's no separate preview surface to keep in
// sync. `aiReview.before` is the page as it was before the first generation, so
// "Discard" restores exactly that (even after edits to the draft) and "Regenerate" in
// append mode replaces only the previously generated sections. Every apply/discard is a
// normal undoable step (replaceContent) rather than a history-clearing reset().
//
// "Change this page" works the same way: the edits are made to `before` (never to a draft
// already under review), and `edit` keeps what changed so the bar can list it and the
// changed blocks can be outlined on the canvas.
interface AiReview {
  before: CanvasContent
  request?: AiGenerateRequest
  edit?: { instruction: string; summary: string; changes: AiPageChange[]; skipped: number }
}
const aiReview = ref<AiReview | null>(null)
const showAiChanges = ref(true)

watch(() => aiReview.value !== null, active => emit('ai-review', active))

// The page AI starts from: the page before any draft under review.
const aiBasePage = computed(() => aiReview.value?.before ?? toJSON())

const aiChangedIds = computed(() => new Set(
  (aiReview.value?.edit?.changes ?? []).filter(c => c.kind !== 'removed').map(c => c.blockId),
))

function onAiGenerate(content: CanvasContent, request: AiGenerateRequest) {
  const before = aiReview.value?.before ?? toJSON()
  replaceContent(request.mode === 'append'
    ? { type: 'canvas', blocks: [...before.blocks, ...content.blocks] }
    : content)
  aiReview.value = { before, request }
  showAiModal.value = false
}

function onAiEdited(result: AiPageEditResponse, instruction: string) {
  const before = aiReview.value?.before ?? toJSON()
  replaceContent(result.content)
  aiReview.value = { before, edit: { instruction, summary: result.summary, changes: result.changes, skipped: result.skipped } }
  showAiChanges.value = true
  showAiModal.value = false
}

function keepAiDraft() {
  const review = aiReview.value
  aiReview.value = null
  if (!review) return
  emit('ai-kept', review.edit
    ? { kind: 'edit', instruction: review.edit.instruction, summary: review.edit.summary }
    : { kind: 'generate', instruction: review.request?.description ?? '', summary: '' })
}

function discardAiDraft() {
  if (aiReview.value) replaceContent(aiReview.value.before)
  aiReview.value = null
}

const CHANGE_ICON: Record<AiPageChange['kind'], string> = { updated: '✎', added: '+', removed: '−', moved: '↕' }
const CHANGE_VERB: Record<AiPageChange['kind'], string> = { updated: 'Changed', added: 'Added', removed: 'Removed', moved: 'Moved' }

function showChange(change: AiPageChange) {
  if (change.kind !== 'removed') selectBlock(change.blockId)
}

// ── Block picker ───────────────────────────────────────────────────────────

const showPicker = ref(false)
const insertTarget = ref<{ parentId: string | null; slot: string | null; index?: number } | undefined>(undefined)

function openPicker(target?: { parentId: string | null; slot: string | null; index?: number }) {
  insertTarget.value = target
  showPicker.value = true
}

function onPick(typeId: string) {
  addBlock(typeId, insertTarget.value)
  showPicker.value = false
  insertTarget.value = undefined
}

// ── Cycle guard shared by every draggable instance (root + nested slots) ────

function checkMove(evt: { draggedContext?: { element?: { id?: string } }; to?: HTMLElement }): boolean {
  const draggedId = evt.draggedContext?.element?.id
  const toOwnerId = evt.to?.dataset?.slotOwner
  if (!draggedId || !toOwnerId) return true // dropping at root is always cycle-safe
  if (toOwnerId === draggedId) return false
  return !isDescendant(canvas.value.blocks, draggedId, toOwnerId)
}

function onRootDragStart() {
  recordDiscrete()
}

// ── Deleting a block ─────────────────────────────────────────────────────────
// No "are you sure?": a notice with Undo instead, so deleting stays one click but a slip
// is easy to see and take back (QA GAP-010).
const deletedNotice = ref(false)
let deletedNoticeTimer: ReturnType<typeof setTimeout> | undefined
function removeBlockWithUndo(id: string) {
  removeBlock(id)
  deletedNotice.value = true
  clearTimeout(deletedNoticeTimer)
  deletedNoticeTimer = setTimeout(() => { deletedNotice.value = false }, 8000)
}
function undoDelete() {
  deletedNotice.value = false
  clearTimeout(deletedNoticeTimer)
  undo()
}
onBeforeUnmount(() => clearTimeout(deletedNoticeTimer))

// ── Provide the mutation API for CanvasBlock.vue at every recursion depth ───

const api: CanvasApi = {
  selectedId,
  selectBlock,
  addBlock,
  removeBlock: removeBlockWithUndo,
  updateBlockProp,
  duplicateBlock,
  moveBlock,
  recordDiscrete,
  checkMove,
  openPicker,
  aiChangedIds,
}
provide(canvasApiKey, api)

// ── Keyboard shortcuts & block clipboard ─────────────────────────────────────
// Skipped while a text input/textarea/contenteditable has focus, so canvas-level
// shortcuts never fight a field's own native editing while the user is typing.

const CLIPBOARD_KEY = 'nuxflow:canvas-clipboard'
const copiedBlock = ref<CanvasBlockData | null>(null)

function readClipboardBlock(): CanvasBlockData | null {
  if (copiedBlock.value) return copiedBlock.value
  try {
    const raw = sessionStorage.getItem(CLIPBOARD_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { __nuxflowBlock?: number; block?: CanvasBlockData }
    if (parsed?.__nuxflowBlock === 1 && parsed.block && typeof parsed.block.type === 'string') {
      copiedBlock.value = parsed.block
      return parsed.block
    }
  }
  catch { /* storage unavailable or malformed */ }
  return null
}

function copySelectedBlock() {
  if (!selectedBlock.value) return
  flushPendingProps()
  const snap = JSON.parse(JSON.stringify(selectedBlock.value)) as CanvasBlockData
  copiedBlock.value = snap
  try {
    sessionStorage.setItem(CLIPBOARD_KEY, JSON.stringify({ __nuxflowBlock: 1, block: snap }))
  }
  catch { /* storage unavailable */ }
}

function pasteBlock() {
  const block = readClipboardBlock()
  if (!block) return
  insertBlockClone(block, selectedId.value)
}

onMounted(() => { readClipboardBlock() })

// Duck-typed, not `instanceof HTMLElement`: keys pressed inside the editor's frame come
// from elements of the frame's own window, which another window's HTMLElement rejects.
function isTextEditingTarget(el: EventTarget | null): boolean {
  const node = el as Partial<HTMLElement> | null
  if (!node || typeof node.tagName !== 'string') return false
  return node.tagName === 'INPUT' || node.tagName === 'TEXTAREA' || node.tagName === 'SELECT' || node.isContentEditable === true
}

// What each settings field held when it got focus, to tell whether anything was typed since.
const valueOnFocus = new WeakMap<EventTarget, string>()
function fieldValue(el: EventTarget | null): string | null {
  const node = el as Partial<HTMLInputElement> | null
  if (!node || typeof node.tagName !== 'string') return null
  if (node.tagName === 'INPUT' || node.tagName === 'TEXTAREA') return String(node.value ?? '')
  if (node.isContentEditable) return String(node.textContent ?? '')
  return null
}
function onFocusIn(e: FocusEvent) {
  const value = fieldValue(e.target)
  if (e.target && value !== null) valueOnFocus.set(e.target, value)
}
function isUntouchedField(el: EventTarget | null): boolean {
  if (!el || !settingsPanelHas(el)) return false
  const before = valueOnFocus.get(el)
  return before !== undefined && before === fieldValue(el)
}
function settingsPanelHas(el: EventTarget): boolean {
  const node = el as Partial<HTMLElement>
  return typeof node.closest === 'function' && Boolean(node.closest('[data-testid="canvas-settings-panel"]'))
}

function hasTextSelection(e: KeyboardEvent): boolean {
  const win = e.view ?? window
  return Boolean(win.getSelection?.()?.toString())
}

// The editor's own outer element: keys pressed elsewhere in the admin page (the Publish
// card, a drop-down, the sidebar) are not for the canvas. Backspace on the Status
// drop-down used to delete the selected block.
const editorRoot = ref<HTMLElement | null>(null)

function onKeydown(e: KeyboardEvent) {
  if (props.readonly) return
  const key = e.key.toLowerCase()
  const mod = e.ctrlKey || e.metaKey
  // A key from the page frame arrives from the frame's own window (CanvasFrame re-emits it).
  const fromFrame = Boolean(e.view && e.view !== window)
  const target = e.target as Node | null
  const inEditor = fromFrame || Boolean(target && editorRoot.value?.contains(target))
  // Nothing focused (e.g. after clicking blank space): shortcuts like undo still work, but
  // never a delete — that needs focus in the page or the editor.
  const nothingFocused = !fromFrame && (target === document.body || target === document.documentElement)
  if (!inEditor && !nothingFocused) return

  // Ctrl/Cmd+S works even inside text inputs when focus is in the preview frame
  // (the host page's window listener handles keydowns outside the frame).
  if (mod && key === 's') {
    if (e.view && e.view !== window) {
      e.preventDefault()
      emit('save')
    }
    return
  }

  if (e.key === 'Escape') {
    if (showPicker.value) {
      showPicker.value = false
      return
    }
    if (selectedId.value && !isTextEditingTarget(e.target)) {
      selectBlock(null)
    }
    return
  }

  // Ctrl/Cmd+Z in a settings field nobody has typed in yet: the field has nothing of its own
  // to undo, so take back the last block change. Clicking a block can leave focus in its
  // first field, and Ctrl+Z then looked like it did nothing (QA GAP-010).
  if (mod && key === 'z' && !e.shiftKey && isUntouchedField(e.target)) {
    e.preventDefault()
    undo()
    return
  }

  if (isTextEditingTarget(e.target)) return

  if (mod) {
    if (key === 'z' && e.shiftKey) {
      e.preventDefault()
      redo()
    }
    else if (key === 'z') {
      e.preventDefault()
      undo()
    }
    else if (key === 'y') {
      e.preventDefault()
      redo()
    }
    else if (key === 'd' && selectedId.value) {
      e.preventDefault()
      duplicateBlock(selectedId.value)
    }
    else if (key === 'c' && selectedBlock.value && !hasTextSelection(e)) {
      e.preventDefault()
      copySelectedBlock()
    }
    else if (key === 'v' && readClipboardBlock()) {
      e.preventDefault()
      pasteBlock()
    }
    return
  }

  if ((e.key === 'Delete' || e.key === 'Backspace') && selectedId.value && inEditor) {
    e.preventDefault()
    removeBlockWithUndo(selectedId.value)
  }
  else if (e.altKey && e.key === 'ArrowUp' && selectedId.value) {
    e.preventDefault()
    moveBlock(selectedId.value, 'up')
  }
  else if (e.altKey && e.key === 'ArrowDown' && selectedId.value) {
    e.preventDefault()
    moveBlock(selectedId.value, 'down')
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))

// ── Preview width ────────────────────────────────────────────────────────────
// The page at a screen width, scaled down to the editor column — 'desktop' by default,
// so a page looks as it does live (and opening the settings panel only rescales it,
// rather than reflowing it into a phone layout). 'fit' uses the column's own width.
// Remembered per browser.

const VIEWPORT_KEY = 'nuxflow:canvas-viewport'
const viewports: Array<{ id: FrameViewport; label: string; path: string }> = [
  { id: 'fit', label: 'Fit to editor', path: 'M4 6h16M4 12h16M4 18h16' },
  { id: 'desktop', label: 'Desktop (1280px)', path: 'M3 5h18v11H3zM8 20h8M12 16v4' },
  { id: 'tablet', label: 'Tablet (768px)', path: 'M6 3h12v18H6zM11 18h2' },
  { id: 'phone', label: 'Phone (390px)', path: 'M8 3h8v18H8zM11.5 18h1' },
]
const viewport = ref<FrameViewport>('desktop')

onMounted(() => {
  try {
    const saved = localStorage.getItem(VIEWPORT_KEY)
    if (saved && viewports.some(v => v.id === saved)) viewport.value = saved as FrameViewport
  }
  catch { /* storage unavailable */ }
})

function setViewport(id: FrameViewport) {
  viewport.value = id
  try { localStorage.setItem(VIEWPORT_KEY, id) }
  catch { /* storage unavailable */ }
}

// ── Saved sections, global blocks & page templates ───────────────────────────
const canvasHost = useCanvasHost()
const showTemplatesModal = ref(false)
const pageTemplates = ref<CanvasTemplateRecord[]>([])
const templatesLoading = ref(false)
const newPageTemplateName = ref('')
const templateNotice = ref('')

async function openTemplatesModal() {
  showTemplatesModal.value = true
  templateNotice.value = ''
  if (!canvasHost.listTemplates) return
  templatesLoading.value = true
  try {
    pageTemplates.value = await canvasHost.listTemplates('page_template')
  } catch {
    pageTemplates.value = []
  } finally {
    templatesLoading.value = false
  }
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

async function saveCurrentAsPageTemplate() {
  const name = newPageTemplateName.value.trim()
  if (!name || !canvas.value.blocks.length || !canvasHost.saveTemplate) return
  try {
    const saved = await canvasHost.saveTemplate({
      name,
      kind: 'page_template',
      blocks: cloneJson(canvas.value.blocks) as unknown as Array<Record<string, unknown>>,
    })
    pageTemplates.value = [saved, ...pageTemplates.value]
    newPageTemplateName.value = ''
    templateNotice.value = `Saved page template "${saved.name}".`
  } catch { /* ignore */ }
}

function applyPageTemplate(tpl: CanvasTemplateRecord, mode: 'replace' | 'append') {
  const cloned = cloneJson(tpl.blocks) as unknown as CanvasBlockData[]
  const withFreshIds = (list: CanvasBlockData[]): CanvasBlockData[] => list.map(b => ({
    ...b,
    id: crypto.randomUUID(),
    ...(b.children
      ? { children: Object.fromEntries(Object.entries(b.children).map(([k, v]) => [k, withFreshIds(v)])) }
      : {}),
  }))
  const fresh = withFreshIds(cloned)
  if (mode === 'replace') {
    replaceContent({ type: 'canvas', blocks: fresh })
  } else {
    replaceContent({ type: 'canvas', blocks: [...canvas.value.blocks, ...fresh] })
  }
  showTemplatesModal.value = false
}

async function deletePageTemplate(id: string) {
  if (!canvasHost.deleteTemplate) return
  try {
    await canvasHost.deleteTemplate(id)
    pageTemplates.value = pageTemplates.value.filter(t => t.id !== id)
  } catch { /* ignore */ }
}

function onPickTemplate(tpl: CanvasTemplateRecord) {
  showPicker.value = false
  if (tpl.kind === 'global') {
    const globalBlock: CanvasBlockData = {
      id: crypto.randomUUID(),
      type: 'canvas-global',
      props: { templateId: tpl.id, templateName: tpl.name },
    }
    insertBlockClone(globalBlock, selectedId.value)
  } else if (tpl.blocks.length > 0) {
    for (const raw of tpl.blocks) {
      insertBlockClone(cloneJson(raw) as unknown as CanvasBlockData, selectedId.value)
    }
  }
  insertTarget.value = undefined
}

async function onSaveBlockAsTemplate(kind: 'section' | 'global', name: string) {
  const blk = selectedBlock.value
  if (!blk || !canvasHost.saveTemplate) return
  try {
    const saved = await canvasHost.saveTemplate({
      name,
      kind,
      blocks: [cloneJson(blk) as unknown as Record<string, unknown>],
    })
    if (kind === 'global') {
      setGlobalTemplate(saved.id, { name: saved.name, blocks: saved.blocks as unknown as CanvasBlockData[] })
      // Replace the selected block on the canvas with a synced reference to the new global block.
      const swap = (list: CanvasBlockData[]): CanvasBlockData[] => list.map((b) => {
        if (b.id === blk.id) {
          return {
            id: b.id,
            type: 'canvas-global',
            props: { templateId: saved.id, templateName: saved.name },
          }
        }
        if (b.children) {
          return { ...b, children: Object.fromEntries(Object.entries(b.children).map(([k, v]) => [k, swap(v)])) }
        }
        return b
      })
      replaceContent({ type: 'canvas', blocks: swap(canvas.value.blocks) })
    }
  } catch { /* ignore */ }
}

// ── Editing a global block for every page (BUG-011) ─────────────────────────
const editingGlobalId = ref<string | null>(null)

/** A renamed global block: keep each copy's stored name in step (the preview reads the live one). */
function onGlobalBlockSaved(entry: { id: string; name: string }) {
  const rename = (list: CanvasBlockData[]): void => {
    for (const b of list) {
      if (b.type === 'canvas-global' && b.props.templateId === entry.id && b.props.templateName !== entry.name) {
        updateBlockProp(b.id, 'templateName', entry.name)
      }
      for (const slot of Object.values(b.children ?? {})) rename(slot)
    }
  }
  rename(canvas.value.blocks)
}

async function onDetachGlobalBlock() {
  const blk = selectedBlock.value
  if (!blk || blk.type !== 'canvas-global' || !canvasHost.listTemplates) return
  const tid = String(blk.props.templateId ?? '')
  if (!tid) return
  try {
    const globals = await canvasHost.listTemplates('global')
    const found = globals.find(g => g.id === tid)
    const replacement = found?.blocks?.[0] as unknown as CanvasBlockData | undefined
    if (!replacement) return
    const fresh = (b: CanvasBlockData): CanvasBlockData => ({
      ...cloneJson(b),
      id: crypto.randomUUID(),
      ...(b.children
        ? { children: Object.fromEntries(Object.entries(b.children).map(([k, v]) => [k, v.map(fresh)])) }
        : {}),
    })
    const detached = fresh(replacement)
    const swap = (list: CanvasBlockData[]): CanvasBlockData[] => list.map((b) => {
      if (b.id === blk.id) return detached
      if (b.children) {
        return { ...b, children: Object.fromEntries(Object.entries(b.children).map(([k, v]) => [k, swap(v)])) }
      }
      return b
    })
    replaceContent({ type: 'canvas', blocks: swap(canvas.value.blocks) })
    selectBlock(detached.id)
  } catch { /* ignore */ }
}

// ── Helpers ──────────────────────────────────────────────────────────────────

const blockCount = computed(() => canvas.value.blocks.length)

function onRootUpdate(list: CanvasBlockData[]) {
  canvas.value.blocks = list
}
</script>

<template>
  <div ref="editorRoot" class="flex flex-col h-full min-h-[500px]" @focusin="onFocusIn">
    <!-- Persistent toolbar -->
    <!--
      z-30: above the blocks' own z-20 action bars as they scroll beneath it. The negative top
      cancels the admin <main>'s padding (p-4 md:p-6), which sticky offsets count from inside
      of; at top-0 the page showed through a strip above the toolbar.
    -->
    <div class="sticky -top-4 md:-top-6 z-30 flex items-center justify-between px-4 py-2 bg-white/90 dark:bg-gray-900/90 backdrop-blur border-b border-gray-200 dark:border-gray-800">
      <div class="flex items-center gap-3">
        <span class="text-xs text-gray-400">
          {{ blockCount }} block{{ blockCount !== 1 ? 's' : '' }}
        </span>
        <span v-if="readonly" class="text-xs font-medium text-amber-600 dark:text-amber-400" data-testid="canvas-readonly">View only</span>
        <div v-else class="flex items-center gap-0.5">
          <button
            type="button"
            aria-label="Undo"
            title="Undo (Ctrl+Z)"
            :disabled="!canUndo"
            class="p-1.5 rounded text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-gray-400 transition-colors"
            @click="undo()"
          >
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 15L4 10l5-5M4 10h11a4 4 0 010 8h-1" />
            </svg>
          </button>
          <button
            type="button"
            aria-label="Redo"
            title="Redo (Ctrl+Shift+Z)"
            :disabled="!canRedo"
            class="p-1.5 rounded text-gray-400 hover:text-gray-700 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-gray-400 transition-colors"
            @click="redo()"
          >
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 15l5-5-5-5M20 10H9a4 4 0 000 8h1" />
            </svg>
          </button>
        </div>
        <div class="hidden sm:flex items-center gap-0.5 rounded-lg bg-gray-100 dark:bg-gray-800 p-0.5" role="group" aria-label="Preview width">
          <button
            v-for="v in viewports"
            :key="v.id"
            type="button"
            :aria-label="v.label"
            :title="v.label"
            :aria-pressed="viewport === v.id"
            class="p-1 rounded-md transition-colors"
            :class="viewport === v.id
              ? 'bg-white dark:bg-gray-900 text-gray-900 dark:text-white shadow-sm'
              : 'text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'"
            @click="setViewport(v.id)"
          >
            <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" :d="v.path" />
            </svg>
          </button>
        </div>
      </div>
      <div v-if="!readonly" class="flex items-center gap-2">
        <button
          v-if="copiedBlock"
          type="button"
          class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 text-xs font-medium hover:border-primary-400 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
          title="Paste copied block (Ctrl+V)"
          @click="pasteBlock()"
        >
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
          </svg>
          Paste
        </button>
        <button
          v-if="canvasHost.listTemplates"
          type="button"
          class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 text-xs font-medium hover:border-primary-400 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
          title="Page templates — save or apply reusable page layouts"
          @click="openTemplatesModal"
        >
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M4 5a1 1 0 011-1h14a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1V5zm0 10a1 1 0 011-1h6a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1v-4zm10 0a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1v-4z" />
          </svg>
          Templates
        </button>
        <button
          class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 text-xs font-medium hover:border-primary-400 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
          title="Change or generate this page with AI"
          data-testid="canvas-ai-button"
          @click="showAiModal = true"
        >
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z" />
          </svg>
          {{ blockCount ? 'AI' : 'AI Generate' }}
        </button>
        <button
          class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary-600 text-white text-xs font-medium hover:bg-primary-700 transition-colors"
          @click="openPicker()"
        >
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M12 4v16m8-8H4" />
          </svg>
          Add block
        </button>
      </div>
    </div>

    <!-- AI draft review bar -->
    <div
      v-if="aiReview"
      role="status"
      class="flex flex-wrap items-center gap-3 px-4 py-2.5 border-b border-primary-200 dark:border-primary-900 bg-primary-50 dark:bg-primary-950/40 text-sm"
    >
      <span class="flex items-center gap-2 text-primary-800 dark:text-primary-200 flex-1 min-w-[12rem]">
        <svg class="w-4 h-4 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z" />
        </svg>
        <span v-if="aiReview.edit" class="min-w-0">
          <span class="font-medium">AI suggestion — nothing is saved until you keep it.</span>
          <span v-if="aiReview.edit.summary" class="block text-xs text-primary-700/90 dark:text-primary-300/90">{{ aiReview.edit.summary }}</span>
        </span>
        <span v-else>AI draft — review it on the canvas, then keep or discard it. Nothing is saved until you keep it.</span>
      </span>
      <div class="flex items-center gap-2">
        <button type="button" class="px-3 py-1.5 rounded-lg text-xs font-medium text-gray-700 dark:text-gray-200 border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 hover:border-red-400 hover:text-red-600 transition-colors" @click="discardAiDraft">
          Discard
        </button>
        <button type="button" class="px-3 py-1.5 rounded-lg text-xs font-medium text-gray-700 dark:text-gray-200 border border-gray-300 dark:border-gray-700 bg-white dark:bg-gray-900 hover:border-primary-400 hover:text-primary-600 transition-colors" @click="showAiModal = true">
          {{ aiReview.edit ? 'Try again' : 'Regenerate' }}
        </button>
        <button type="button" data-testid="ai-keep" class="px-3 py-1.5 rounded-lg text-xs font-medium text-white bg-primary-600 hover:bg-primary-700 transition-colors" @click="keepAiDraft">
          Keep
        </button>
      </div>
      <div v-if="aiReview.edit" class="basis-full">
        <button type="button" class="text-xs font-medium text-primary-700 dark:text-primary-300 hover:underline" :aria-expanded="showAiChanges" @click="showAiChanges = !showAiChanges">
          {{ showAiChanges ? 'Hide' : 'Show' }} what changed ({{ aiReview.edit.changes.length }})
        </button>
        <ul v-if="showAiChanges" class="mt-1.5 space-y-1" data-testid="ai-change-list">
          <li v-for="(c, i) in aiReview.edit.changes" :key="i">
            <button
              type="button"
              class="flex items-start gap-2 text-left text-xs text-gray-700 dark:text-gray-200 hover:text-primary-700 dark:hover:text-primary-300 disabled:hover:text-gray-700 disabled:cursor-default"
              :disabled="c.kind === 'removed'"
              @click="showChange(c)"
            >
              <span class="w-4 shrink-0 text-center font-semibold text-primary-600" aria-hidden="true">{{ CHANGE_ICON[c.kind] }}</span>
              <span>
                <span class="font-medium">{{ CHANGE_VERB[c.kind] }} {{ c.blockName }}</span><span v-if="c.fields?.length" class="text-gray-500 dark:text-gray-400"> ({{ c.fields.join(', ') }})</span><span v-if="c.note"> — {{ c.note }}</span>
              </span>
            </button>
          </li>
        </ul>
        <p v-if="showAiChanges && aiReview.edit.skipped" class="mt-1 text-xs text-gray-500 dark:text-gray-400">
          {{ aiReview.edit.skipped }} suggested {{ aiReview.edit.skipped === 1 ? 'change was' : 'changes were' }} left out because {{ aiReview.edit.skipped === 1 ? 'it' : 'they' }} didn't fit the page's blocks.
        </p>
      </div>
    </div>

    <div
      v-if="deletedNotice"
      class="sticky top-8 z-30 flex items-center justify-center gap-3 px-4 py-2 border-b border-gray-200 dark:border-gray-800 bg-gray-900 text-white text-xs"
      role="status"
      data-testid="canvas-deleted-notice"
    >
      <span>Block deleted.</span>
      <button type="button" class="font-semibold underline underline-offset-2 hover:text-primary-300" @click="undoDelete">Undo</button>
    </div>

    <!-- Editor body -->
    <div class="relative flex flex-1 overflow-clip">
      <!--
        Canvas area: the page, drawn in a frame with the site's theme (CanvasFrame.vue).
        As tall as the screen below the admin header and this toolbar — the same height
        the settings panel beside it is capped at — and the frame scrolls inside itself.
      -->
      <CanvasFrame
        class="flex-1 min-w-0 h-[calc(100dvh-7rem)] min-h-[500px]"
        :viewport="viewport"
        @keydown="onKeydown"
        @background-click="selectBlock(null)"
      >
        <!-- Empty state -->
        <div
          v-if="!canvas.blocks.length"
          class="flex flex-col items-center justify-center h-full min-h-[360px] gap-3"
        >
          <div class="w-14 h-14 rounded-2xl bg-gray-100 dark:bg-gray-800 flex items-center justify-center">
            <svg class="w-7 h-7 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M4 5a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1V5zm10 0a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1V5zM4 15a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H5a1 1 0 01-1-1v-4zm10 0a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1h-4a1 1 0 01-1-1v-4z" />
            </svg>
          </div>
          <p class="text-sm text-gray-400">No blocks yet</p>
          <button
            v-if="!readonly"
            class="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-primary-600 text-white text-sm font-medium hover:bg-primary-700 transition-colors"
            @click="openPicker()"
          >
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 4v16m8-8H4" />
            </svg>
            Add your first block
          </button>
        </div>

        <!-- Block list -->
        <!-- View only: the blocks as they look, nothing to select, drag or insert. -->
        <div v-else-if="readonly" class="pb-8" data-frame-background>
          <CanvasBlock v-for="element in canvas.blocks" :key="element.id" :block="element" />
        </div>

        <div v-else class="pb-8" data-frame-background>
          <InsertDivider @click="openPicker({ parentId: null, slot: null, index: 0 })" />

          <draggable
            :model-value="canvas.blocks"
            item-key="id"
            group="canvas-blocks"
            handle=".canvas-drag-handle"
            :move="checkMove"
            @update:model-value="onRootUpdate"
            @start="onRootDragStart"
          >
            <template #item="{ element, index }">
              <div>
                <CanvasBlock
                  :block="element"
                  :selected="selectedId === element.id"
                  editing
                  :is-first="index === 0"
                  :is-last="index === blockCount - 1"
                />
                <InsertDivider @click="openPicker({ parentId: null, slot: null, index: index + 1 })" />
              </div>
            </template>
          </draggable>
        </div>
      </CanvasFrame>

      <!-- Backdrop overlay on mobile/tablet viewports -->
      <div
        v-if="selectedBlock && selectedDefinition"
        class="lg:hidden fixed inset-0 z-30 bg-black/30 dark:bg-black/50 backdrop-blur-sm transition-opacity"
        @click="selectBlock(null)"
      />

      <!-- Settings panel -->
      <SettingsPanel
        v-if="selectedBlock && selectedDefinition"
        :block="selectedBlock"
        :definition="selectedDefinition"
        :move-targets="getMoveTargets(selectedBlock.id)"
        @update:prop="(key, val) => updateBlockProp(selectedBlock!.id, key, val)"
        @close="selectBlock(null)"
        @remove="removeBlockWithUndo(selectedBlock!.id)"
        @duplicate="duplicateBlock(selectedBlock!.id)"
        @move-up="moveBlock(selectedBlock!.id, 'up')"
        @move-down="moveBlock(selectedBlock!.id, 'down')"
        @move-to="(t) => moveBlockTo(selectedBlock!.id, t)"
        @save-as-template="onSaveBlockAsTemplate"
        @detach-global="onDetachGlobalBlock"
        @edit-global="editingGlobalId = String(selectedBlock!.props.templateId ?? '') || null"
      />
    </div>

    <GlobalBlockEditModal
      v-if="editingGlobalId"
      :template-id="editingGlobalId"
      @close="editingGlobalId = null"
      @saved="onGlobalBlockSaved"
    />

    <!-- Block picker modal -->
    <BlockPicker
      v-if="showPicker"
      @pick="onPick"
      @pick-template="onPickTemplate"
      @close="showPicker = false"
    />

    <!-- Page templates modal -->
    <div v-if="showTemplatesModal" class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" @click.self="showTemplatesModal = false">
      <div class="bg-white dark:bg-gray-900 rounded-xl shadow-2xl w-full max-w-lg max-h-[80vh] flex flex-col overflow-hidden">
        <div class="flex items-center justify-between px-5 py-3.5 border-b border-gray-200 dark:border-gray-800">
          <h2 class="text-sm font-semibold text-gray-900 dark:text-white">Page templates</h2>
          <button type="button" class="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300" aria-label="Close" @click="showTemplatesModal = false">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div class="p-5 space-y-4 overflow-y-auto">
          <form v-if="blockCount > 0" class="space-y-2 pb-4 border-b border-gray-200 dark:border-gray-800" @submit.prevent="saveCurrentAsPageTemplate">
            <label class="block text-xs font-medium text-gray-600 dark:text-gray-400">Save current page layout as a template</label>
            <div class="flex gap-2">
              <input
                v-model="newPageTemplateName"
                type="text"
                maxlength="120"
                placeholder="e.g. Service landing page"
                class="flex-1 px-3 py-1.5 text-sm rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
              >
              <button type="submit" :disabled="!newPageTemplateName.trim()" class="px-3 py-1.5 rounded-lg bg-primary-600 text-white text-xs font-medium hover:bg-primary-700 disabled:opacity-40">
                Save template
              </button>
            </div>
            <p v-if="templateNotice" class="text-xs text-green-600 dark:text-green-400">{{ templateNotice }}</p>
          </form>

          <div class="space-y-2">
            <p class="text-xs font-semibold uppercase tracking-wide text-gray-400">Saved page templates</p>
            <p v-if="templatesLoading" class="text-xs text-gray-400 py-4 text-center">Loading templates…</p>
            <p v-else-if="!pageTemplates.length" class="text-xs text-gray-400 py-4 text-center">
              No saved page templates yet. Build a layout and save it above to reuse it on future pages.
            </p>
            <div v-else class="space-y-2">
              <div
                v-for="tpl in pageTemplates"
                :key="tpl.id"
                class="flex items-center justify-between gap-2 p-3 rounded-lg border border-gray-200 dark:border-gray-800"
              >
                <div class="min-w-0">
                  <p class="text-sm font-medium text-gray-900 dark:text-white truncate">{{ tpl.name }}</p>
                  <p class="text-xs text-gray-400">{{ tpl.blocks.length }} block{{ tpl.blocks.length === 1 ? '' : 's' }}</p>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    class="px-2.5 py-1 rounded-md bg-primary-600 text-white text-xs font-medium hover:bg-primary-700"
                    @click="applyPageTemplate(tpl, 'replace')"
                  >
                    Use
                  </button>
                  <button
                    v-if="blockCount > 0"
                    type="button"
                    class="px-2 py-1 rounded-md border border-gray-200 dark:border-gray-700 text-xs text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800"
                    @click="applyPageTemplate(tpl, 'append')"
                  >
                    Append
                  </button>
                  <button
                    type="button"
                    class="p-1 text-gray-400 hover:text-red-500"
                    title="Delete template"
                    aria-label="Delete template"
                    @click="deletePageTemplate(tpl.id)"
                  >
                    <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                    </svg>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- AI generate modal -->
    <AiGenerateModal
      v-if="showAiModal"
      :has-blocks="(aiReview ? aiReview.before.blocks.length : blockCount) > 0"
      :initial="aiReview?.request"
      :page="aiBasePage"
      :initial-instruction="aiReview?.edit?.instruction ?? startInstruction"
      @generate="onAiGenerate"
      @edited="onAiEdited"
      @close="showAiModal = false"
    />
  </div>
</template>

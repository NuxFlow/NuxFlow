<script setup lang="ts">
// The Canvas page builder. Its pieces: the block tree and history (useCanvas), the AI draft
// under review (useCanvasAiReview), copy and paste (useBlockClipboard), keyboard shortcuts
// (useCanvasShortcuts), saved sections, global blocks and page templates (useCanvasTemplates)
// and the preview width (useFrameViewport).
import { ref, watch, computed, provide, onMounted, onBeforeUnmount } from 'vue'
import draggable from 'vuedraggable'
import type { CanvasContent, CanvasBlockData, AiPageChange } from '../types'
import { isCanvasContent, emptyCanvas } from '../types'
import type { CanvasTemplateRecord } from '../host'
import { isDescendant } from '../tree'
import { useCanvas } from './useCanvas'
import { canvasApiKey, type CanvasApi } from './canvasApi'
import { useCanvasAiReview, type AiKeptInfo } from './useCanvasAiReview'
import { useBlockClipboard } from './useBlockClipboard'
import { useCanvasShortcuts } from './useCanvasShortcuts'
import { useCanvasTemplates } from './useCanvasTemplates'
import { useFrameViewport } from './useFrameViewport'
import CanvasBlock from './CanvasBlock.vue'
import BlockPicker from './BlockPicker.vue'
import SettingsPanel from './SettingsPanel.vue'
import GlobalBlockEditModal from './GlobalBlockEditModal.vue'
import InsertDivider from './InsertDivider.vue'
import AiGenerateModal from './AiGenerateModal.vue'
import AiReviewBar from './AiReviewBar.vue'
import CanvasToolbar from './CanvasToolbar.vue'
import PageTemplatesModal from './PageTemplatesModal.vue'
import CanvasFrame from './CanvasFrame.vue'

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
  'ai-kept': [info: AiKeptInfo]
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

// ── AI generation and "Change this page" ───────────────────────────────────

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

const ai = useCanvasAiReview({
  toJSON,
  replaceContent,
  onActive: active => emit('ai-review', active),
  onKept: info => emit('ai-kept', info),
})
const { review: aiReview, showChanges: showAiChanges, basePage: aiBasePage } = ai

function showChange(change: AiPageChange) {
  if (change.kind !== 'removed') selectBlock(change.blockId)
}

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
    ai.forget()
  }
})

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
  aiChangedIds: ai.changedIds,
}
provide(canvasApiKey, api)

// ── Copy and paste, keyboard shortcuts ───────────────────────────────────────

const { copiedBlock, readClipboardBlock, copySelectedBlock, pasteBlock } = useBlockClipboard({
  selectedId, selectedBlock, flushPendingProps, insertBlockClone,
})

// The editor's own outer element: keys pressed elsewhere in the admin page are not for the canvas.
const editorRoot = ref<HTMLElement | null>(null)

const { onKeydown, onFocusIn } = useCanvasShortcuts({
  readonly: () => Boolean(props.readonly),
  editorRoot,
  showPicker,
  selectedId,
  selectedBlock,
  selectBlock,
  undo,
  redo,
  duplicateBlock,
  moveBlock,
  removeBlock: removeBlockWithUndo,
  copySelectedBlock,
  readClipboardBlock,
  pasteBlock,
  onSave: () => emit('save'),
})

// ── Preview width ────────────────────────────────────────────────────────────

const { viewport, setViewport } = useFrameViewport()

// ── Saved sections, global blocks & page templates ───────────────────────────

const {
  canListTemplates, showTemplatesModal, pageTemplates, templatesLoading, newPageTemplateName, templateNotice,
  openTemplatesModal, saveCurrentAsPageTemplate, applyPageTemplate, deletePageTemplate,
  insertTemplate, saveBlockAsTemplate, onGlobalBlockSaved, detachGlobalBlock,
} = useCanvasTemplates({ canvas, selectedId, selectedBlock, selectBlock, replaceContent, insertBlockClone, updateBlockProp })

function onPickTemplate(tpl: CanvasTemplateRecord) {
  showPicker.value = false
  insertTemplate(tpl)
  insertTarget.value = undefined
}

// Editing a global block for every page (BUG-011).
const editingGlobalId = ref<string | null>(null)

// ── Helpers ──────────────────────────────────────────────────────────────────

const blockCount = computed(() => canvas.value.blocks.length)

function onRootUpdate(list: CanvasBlockData[]) {
  canvas.value.blocks = list
}
</script>

<template>
  <div ref="editorRoot" class="flex flex-col h-full min-h-[500px]" @focusin="onFocusIn">
    <CanvasToolbar
      :block-count="blockCount"
      :readonly="Boolean(readonly)"
      :can-undo="canUndo"
      :can-redo="canRedo"
      :viewport="viewport"
      :can-paste="Boolean(copiedBlock)"
      :can-templates="canListTemplates"
      @undo="undo()"
      @redo="redo()"
      @set-viewport="setViewport"
      @paste="pasteBlock()"
      @templates="openTemplatesModal"
      @ai="showAiModal = true"
      @add-block="openPicker()"
    />

    <AiReviewBar
      v-if="aiReview"
      v-model:show-changes="showAiChanges"
      :review="aiReview"
      @discard="ai.discard"
      @retry="showAiModal = true"
      @keep="ai.keep"
      @show-change="showChange"
    />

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
        @save-as-template="saveBlockAsTemplate"
        @detach-global="detachGlobalBlock"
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

    <PageTemplatesModal
      v-if="showTemplatesModal"
      v-model:name="newPageTemplateName"
      :templates="pageTemplates"
      :loading="templatesLoading"
      :block-count="blockCount"
      :notice="templateNotice"
      @close="showTemplatesModal = false"
      @save="saveCurrentAsPageTemplate"
      @apply="applyPageTemplate"
      @delete="deletePageTemplate"
    />

    <!-- AI generate modal -->
    <AiGenerateModal
      v-if="showAiModal"
      :has-blocks="(aiReview ? aiReview.before.blocks.length : blockCount) > 0"
      :initial="aiReview?.request"
      :page="aiBasePage"
      :initial-instruction="aiReview?.edit?.instruction ?? startInstruction"
      @generate="(content, request) => { ai.onGenerated(content, request); showAiModal = false }"
      @edited="(result, instruction) => { ai.onEdited(result, instruction); showAiModal = false }"
      @close="showAiModal = false"
    />
  </div>
</template>

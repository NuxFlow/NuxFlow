<script setup lang="ts">
// The Canvas editor's toolbar, kept in view while the page scrolls: block count, undo/redo,
// preview width, and Paste / Templates / AI / Add block.
import type { FrameViewport } from './CanvasFrame.vue'
import { FRAME_VIEWPORTS } from './useFrameViewport'

defineProps<{
  blockCount: number
  readonly: boolean
  canUndo: boolean
  canRedo: boolean
  viewport: FrameViewport
  /** A copied block is waiting to be pasted. */
  canPaste: boolean
  /** The app stores page templates (CanvasHost.listTemplates). */
  canTemplates: boolean
}>()

defineEmits<{
  undo: []
  redo: []
  setViewport: [id: FrameViewport]
  paste: []
  templates: []
  ai: []
  addBlock: []
}>()
</script>

<template>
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
          @click="$emit('undo')"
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
          @click="$emit('redo')"
        >
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 15l5-5-5-5M20 10H9a4 4 0 000 8h1" />
          </svg>
        </button>
      </div>
      <div class="hidden sm:flex items-center gap-0.5 rounded-lg bg-gray-100 dark:bg-gray-800 p-0.5" role="group" aria-label="Preview width">
        <button
          v-for="v in FRAME_VIEWPORTS"
          :key="v.id"
          type="button"
          :aria-label="v.label"
          :title="v.label"
          :aria-pressed="viewport === v.id"
          class="p-1 rounded-md transition-colors"
          :class="viewport === v.id
            ? 'bg-white dark:bg-gray-900 text-gray-900 dark:text-white shadow-sm'
            : 'text-gray-400 hover:text-gray-700 dark:hover:text-gray-200'"
          @click="$emit('setViewport', v.id)"
        >
          <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" :d="v.path" />
          </svg>
        </button>
      </div>
    </div>
    <div v-if="!readonly" class="flex items-center gap-2">
      <button
        v-if="canPaste"
        type="button"
        class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 text-xs font-medium hover:border-primary-400 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
        title="Paste copied block (Ctrl+V)"
        @click="$emit('paste')"
      >
        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
        </svg>
        Paste
      </button>
      <button
        v-if="canTemplates"
        type="button"
        class="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 text-xs font-medium hover:border-primary-400 hover:text-primary-600 dark:hover:text-primary-400 transition-colors"
        title="Page templates — save or apply reusable page layouts"
        @click="$emit('templates')"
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
        @click="$emit('ai')"
      >
        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z" />
        </svg>
        {{ blockCount ? 'AI' : 'AI Generate' }}
      </button>
      <button
        class="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-primary-600 text-white text-xs font-medium hover:bg-primary-700 transition-colors"
        @click="$emit('addBlock')"
      >
        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2.5" d="M12 4v16m8-8H4" />
        </svg>
        Add block
      </button>
    </div>
  </div>
</template>

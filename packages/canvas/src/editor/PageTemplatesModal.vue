<script setup lang="ts">
// Saving the page's layout as a template, and starting from (or adding) a saved one
// (useCanvasTemplates).
import type { CanvasTemplateRecord } from '../host'

defineProps<{
  templates: CanvasTemplateRecord[]
  loading: boolean
  /** The page's own block count: nothing to save or append to while it's empty. */
  blockCount: number
  notice: string
}>()

defineEmits<{
  close: []
  save: []
  apply: [template: CanvasTemplateRecord, mode: 'replace' | 'append']
  delete: [id: string]
}>()

const name = defineModel<string>('name', { required: true })
</script>

<template>
  <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" @click.self="$emit('close')">
    <div class="bg-white dark:bg-gray-900 rounded-xl shadow-2xl w-full max-w-lg max-h-[80vh] flex flex-col overflow-hidden">
      <div class="flex items-center justify-between px-5 py-3.5 border-b border-gray-200 dark:border-gray-800">
        <h2 class="text-sm font-semibold text-gray-900 dark:text-white">Page templates</h2>
        <button type="button" class="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300" aria-label="Close" @click="$emit('close')">
          <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
      </div>
      <div class="p-5 space-y-4 overflow-y-auto">
        <form v-if="blockCount > 0" class="space-y-2 pb-4 border-b border-gray-200 dark:border-gray-800" @submit.prevent="$emit('save')">
          <label class="block text-xs font-medium text-gray-600 dark:text-gray-400">Save current page layout as a template</label>
          <div class="flex gap-2">
            <input
              v-model="name"
              type="text"
              maxlength="120"
              placeholder="e.g. Service landing page"
              class="flex-1 px-3 py-1.5 text-sm rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
            >
            <button type="submit" :disabled="!name.trim()" class="px-3 py-1.5 rounded-lg bg-primary-600 text-white text-xs font-medium hover:bg-primary-700 disabled:opacity-40">
              Save template
            </button>
          </div>
          <p v-if="notice" class="text-xs text-green-600 dark:text-green-400">{{ notice }}</p>
        </form>

        <div class="space-y-2">
          <p class="text-xs font-semibold uppercase tracking-wide text-gray-400">Saved page templates</p>
          <p v-if="loading" class="text-xs text-gray-400 py-4 text-center">Loading templates…</p>
          <p v-else-if="!templates.length" class="text-xs text-gray-400 py-4 text-center">
            No saved page templates yet. Build a layout and save it above to reuse it on future pages.
          </p>
          <div v-else class="space-y-2">
            <div
              v-for="tpl in templates"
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
                  @click="$emit('apply', tpl, 'replace')"
                >
                  Use
                </button>
                <button
                  v-if="blockCount > 0"
                  type="button"
                  class="px-2 py-1 rounded-md border border-gray-200 dark:border-gray-700 text-xs text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800"
                  @click="$emit('apply', tpl, 'append')"
                >
                  Append
                </button>
                <button
                  type="button"
                  class="p-1 text-gray-400 hover:text-red-500"
                  title="Delete template"
                  aria-label="Delete template"
                  @click="$emit('delete', tpl.id)"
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
</template>

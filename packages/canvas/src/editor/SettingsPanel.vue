<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import type { CanvasBlockData, CanvasBlockDefinition, FieldSchema } from '../types'
import type { PickedMedia } from '../utils/gallery'
import {
  BLOCK_ANCHOR_PROP,
  BLOCK_HIDE_DESKTOP_PROP,
  BLOCK_HIDE_MOBILE_PROP,
  BLOCK_HIDE_TABLET_PROP,
  normalizeBlockAnchor,
} from '../utils/block-props'
import FieldRenderer from './FieldRenderer.vue'
import { normalizeImageValue } from '../utils/json'
import { useCanvasHost } from '../host'

import type { CanvasMoveTarget } from './useCanvas'

const props = defineProps<{
  block: CanvasBlockData
  definition: CanvasBlockDefinition
  moveTargets?: CanvasMoveTarget[]
}>()

const emit = defineEmits<{
  'update:prop': [key: string, value: unknown]
  close: []
  remove: []
  duplicate: []
  moveUp: []
  moveDown: []
  moveTo: [target: { parentId: string | null; slot: string | null }]
  saveAsTemplate: [kind: 'section' | 'global', name: string]
  detachGlobal: []
  editGlobal: []
}>()

const savingKind = ref<'section' | 'global' | null>(null)
const templateName = ref('')

function startSaveTemplate(kind: 'section' | 'global') {
  savingKind.value = kind
  templateName.value = props.definition.name
}

function submitSaveTemplate() {
  const name = templateName.value.trim()
  if (!name || !savingKind.value) return
  emit('saveAsTemplate', savingKind.value, name)
  savingKind.value = null
  templateName.value = ''
}

function onMoveToChange(e: Event) {
  const select = e.target as HTMLSelectElement
  const idx = Number(select.value)
  select.value = ''
  const target = props.moveTargets?.[idx]
  if (target) emit('moveTo', { parentId: target.parentId, slot: target.slot })
}

// Only show fields whose condition (if any) passes against the current props
const visibleFields = computed(() =>
  props.definition.fields.filter(f => !f.condition || f.condition(props.block.props)),
)

const hasFieldGroups = computed(() => visibleFields.value.some(f => Boolean(f.group)))

const fieldGroups = computed(() => {
  const order: string[] = []
  const byName = new Map<string, FieldSchema[]>()
  for (const field of visibleFields.value) {
    const name = field.group || 'General'
    if (!byName.has(name)) {
      byName.set(name, [])
      order.push(name)
    }
    byName.get(name)!.push(field)
  }
  return order.map((name, idx) => ({ name, fields: byName.get(name)!, defaultOpen: idx === 0 }))
})

// A library image brings its alt text (and caption, if the block has none yet) with it,
// so describing a photo once in Media is enough.
function fillFromLibrary(field: FieldSchema, file: PickedMedia) {
  const alt = file.altText?.trim()
  if (field.altKey && alt) emit('update:prop', field.altKey, alt)
  const caption = file.caption?.trim()
  if (field.captionKey && caption && !String(props.block.props[field.captionKey] ?? '').trim()) {
    emit('update:prop', field.captionKey, caption)
  }
}

// ── AI focal point ───────────────────────────────────────────────────────────
// Blocks with focalX/focalY sliders (the Image block) get a "Suggest" button that asks a
// vision model where the subject is (POST /api/v1/ai/suggest-focal-point). The image
// must be in the site's media library — the server only looks images up there.
const focalImageUrl = computed(() => {
  const keys = new Set(visibleFields.value.map(f => f.key))
  if (!keys.has('focalX') || !keys.has('focalY')) return ''
  const imageField = props.definition.fields.find(f => f.type === 'image')
  return imageField ? normalizeImageValue(props.block.props[imageField.key]).url : ''
})
const host = useCanvasHost()
const focalLoading = ref(false)
const focalError = ref('')
watch(() => props.block.id, () => { focalError.value = '' })

async function suggestFocalPoint() {
  if (!focalImageUrl.value || focalLoading.value) return
  focalLoading.value = true
  focalError.value = ''
  try {
    const data = await host.suggestFocalPoint(focalImageUrl.value)
    emit('update:prop', 'focalX', data.focalX)
    emit('update:prop', 'focalY', data.focalY)
  }
  catch (e: unknown) {
    focalError.value = e instanceof Error ? e.message : 'Could not suggest a focal point'
  }
  finally {
    focalLoading.value = false
  }
}
</script>

<template>
  <!--
    Sized to the screen, never to the canvas: the editor grows with the page, so a panel
    sized to it was thousands of pixels tall, mostly blank, and its controls could be far
    off screen from the block just selected.
    Below lg it's a drawer pinned to the screen. From lg it stays beside the canvas as the
    admin's <main> scrolls, directly under the editor's sticky toolbar. Sticky offsets count
    from inside <main>'s padding (p-6), so top-6 is the toolbar's 3rem less that padding, and
    7rem is the toolbar plus the admin header (h-16). Sticky needs every ancestor up to <main>
    to be free of overflow-hidden/auto, so those wrappers use overflow-clip.
  -->
  <aside class="max-lg:fixed max-lg:inset-y-0 max-lg:right-0 max-lg:z-40 max-lg:h-dvh max-lg:shadow-2xl lg:sticky lg:top-6 lg:self-start lg:max-h-[calc(100dvh-7rem)] flex flex-col bg-white dark:bg-gray-900 border-l border-gray-200 dark:border-gray-800 w-full sm:w-80 lg:w-72 shrink-0" data-testid="canvas-settings-panel">
    <!-- Header -->
    <div class="flex items-center justify-between px-4 py-3 border-b border-gray-200 dark:border-gray-800">
      <div class="flex items-center gap-2">
        <UIcon :name="definition.icon" mode="svg" class="w-4 h-4 text-primary-500 shrink-0" />
        <span class="text-sm font-semibold text-gray-900 dark:text-white">{{ definition.name }}</span>
      </div>
      <button
        class="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-colors"
        aria-label="Close panel"
        title="Close panel"
        @click="emit('close')"
      >
        <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    </div>

    <!-- Quick actions -->
    <div class="flex items-center gap-1 px-3 py-2 border-b border-gray-100 dark:border-gray-800">
      <button
        class="flex items-center gap-1 px-2 py-1 text-xs rounded hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-500 dark:text-gray-400 transition-colors"
        title="Move up"
        @click="emit('moveUp')"
      >
        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 15l7-7 7 7" />
        </svg>
        Up
      </button>
      <button
        class="flex items-center gap-1 px-2 py-1 text-xs rounded hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-500 dark:text-gray-400 transition-colors"
        title="Move down"
        @click="emit('moveDown')"
      >
        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7" />
        </svg>
        Down
      </button>
      <button
        class="flex items-center gap-1 px-2 py-1 text-xs rounded hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-500 dark:text-gray-400 transition-colors"
        title="Duplicate block (Ctrl+D)"
        @click="emit('duplicate')"
      >
        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <rect x="9" y="9" width="13" height="13" rx="2" stroke-width="2" /><rect x="2" y="2" width="13" height="13" rx="2" stroke-width="2" />
        </svg>
        Duplicate
      </button>
      <button
        class="ml-auto flex items-center gap-1 px-2 py-1 text-xs rounded hover:bg-red-50 dark:hover:bg-red-950 text-red-500 transition-colors"
        title="Remove block"
        @click="emit('remove')"
      >
        <svg class="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
        </svg>
        Delete
      </button>
    </div>

    <!-- Move to another column / container (works on touch devices & keyboards without dragging) -->
    <div v-if="moveTargets?.length" class="px-3 py-2 border-b border-gray-100 dark:border-gray-800 flex items-center gap-2">
      <label class="text-xs text-gray-500 dark:text-gray-400 shrink-0" for="canvas-move-to">Move to</label>
      <select
        id="canvas-move-to"
        class="flex-1 min-w-0 px-2 py-1 text-xs rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
        @change="onMoveToChange"
      >
        <option value="">Choose column or container…</option>
        <option v-for="(t, idx) in moveTargets" :key="`${t.parentId ?? 'root'}:${t.slot ?? ''}`" :value="idx">
          {{ t.label }}
        </option>
      </select>
    </div>

    <!-- Fields -->
    <!-- Contained only in the drawer: from lg, a tall panel's end can be below the fold until the page scrolls too. -->
    <div class="flex-1 overflow-y-auto max-lg:overscroll-contain px-4 py-3 space-y-4">
      <template v-if="hasFieldGroups">
        <details
          v-for="group in fieldGroups"
          :key="group.name"
          :open="group.defaultOpen"
          class="rounded-lg border border-gray-100 dark:border-gray-800 bg-gray-50/40 dark:bg-gray-950/30"
        >
          <summary class="flex items-center justify-between px-3 py-2 text-xs font-semibold uppercase tracking-wide text-gray-600 dark:text-gray-300 cursor-pointer select-none">
            <span>{{ group.name }}</span>
            <span class="text-[11px] font-normal text-gray-400">{{ group.fields.length }}</span>
          </summary>
          <div class="px-3 pb-3 pt-1 space-y-3 border-t border-gray-100 dark:border-gray-800">
            <div v-for="field in group.fields" :key="field.key">
              <label class="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">
                {{ field.label }}
              </label>
              <FieldRenderer
                :field="field"
                :model-value="block.props[field.key]"
                :context="block.props"
                @update:model-value="emit('update:prop', field.key, $event)"
                @picked="fillFromLibrary(field, $event)"
              />
            </div>
          </div>
        </details>
      </template>

      <template v-else>
        <div v-for="field in visibleFields" :key="field.key">
          <label class="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">
            {{ field.label }}
          </label>
          <FieldRenderer
            :field="field"
            :model-value="block.props[field.key]"
            :context="block.props"
            @update:model-value="emit('update:prop', field.key, $event)"
            @picked="fillFromLibrary(field, $event)"
          />
          <div v-if="field.key === 'focalY' && focalImageUrl" class="mt-2">
            <button
              type="button"
              class="inline-flex items-center gap-1.5 text-xs font-medium text-primary-600 dark:text-primary-400 hover:underline disabled:opacity-50"
              :disabled="focalLoading"
              @click="suggestFocalPoint"
            >
              <UIcon :name="focalLoading ? 'i-lucide-loader-2' : 'i-lucide-sparkles'" mode="svg" class="w-3.5 h-3.5" :class="{ 'animate-spin': focalLoading }" />
              {{ focalLoading ? 'Finding the subject…' : 'Suggest focal point with AI' }}
            </button>
            <p v-if="focalError" class="text-xs text-red-500 mt-1">{{ focalError }}</p>
          </div>
        </div>
      </template>

      <p v-if="!visibleFields.length && block.type !== 'canvas-global'" class="text-xs text-gray-400 text-center py-4">
        No settings for this block.
      </p>

      <!-- Global block detach action -->
      <div v-if="block.type === 'canvas-global'" class="rounded-lg border border-primary-200 dark:border-primary-800 bg-primary-50/50 dark:bg-primary-950/30 p-3 space-y-2">
        <p class="text-xs font-semibold text-primary-800 dark:text-primary-200">
          Synced global block: {{ block.props.templateName || 'Global block' }}
        </p>
        <p class="text-[11px] text-gray-500 dark:text-gray-400">
          Editing it changes every page that uses it. Detach it to change this page's copy on its own.
        </p>
        <button
          type="button"
          class="w-full px-3 py-1.5 text-xs font-medium rounded-lg bg-primary-600 text-white hover:bg-primary-700 transition-colors"
          data-testid="edit-global-block"
          @click="emit('editGlobal')"
        >
          Edit global block
        </button>
        <button
          type="button"
          class="w-full px-3 py-1.5 text-xs font-medium rounded-lg border border-primary-300 dark:border-primary-700 text-primary-700 dark:text-primary-300 hover:bg-primary-100 dark:hover:bg-primary-900/40 transition-colors"
          @click="emit('detachGlobal')"
        >
          Detach to regular block
        </button>
      </div>

      <!-- Reuse: save block as a section or synced global block -->
      <div v-else class="border-t border-gray-100 dark:border-gray-800 pt-3 space-y-2">
        <p class="block text-xs font-medium text-gray-600 dark:text-gray-400">Reuse this block</p>
        <div v-if="!savingKind" class="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            class="px-2 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 text-xs font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
            @click="startSaveTemplate('section')"
          >
            Save section
          </button>
          <button
            type="button"
            class="px-2 py-1.5 rounded-lg border border-gray-200 dark:border-gray-700 text-xs font-medium text-gray-600 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
            @click="startSaveTemplate('global')"
          >
            Make global
          </button>
        </div>
        <form v-else class="space-y-1.5" @submit.prevent="submitSaveTemplate">
          <input
            v-model="templateName"
            type="text"
            maxlength="120"
            :placeholder="savingKind === 'global' ? 'Global block name…' : 'Saved section name…'"
            class="w-full px-2.5 py-1.5 text-xs rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
          >
          <div class="flex items-center justify-end gap-1.5">
            <button type="button" class="px-2 py-1 text-xs text-gray-500 hover:text-gray-700" @click="savingKind = null">Cancel</button>
            <button type="submit" :disabled="!templateName.trim()" class="px-2.5 py-1 text-xs font-medium rounded bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-40">
              {{ savingKind === 'global' ? 'Save global' : 'Save section' }}
            </button>
          </div>
        </form>
      </div>

      <!-- Every block: per-device show/hide on public pages. -->
      <div class="border-t border-gray-100 dark:border-gray-800 pt-3">
        <p class="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">Hide on devices</p>
        <div class="grid grid-cols-3 gap-1.5">
          <button
            v-for="dev in [
              { prop: BLOCK_HIDE_MOBILE_PROP, label: 'Mobile', icon: 'i-lucide-smartphone' },
              { prop: BLOCK_HIDE_TABLET_PROP, label: 'Tablet', icon: 'i-lucide-tablet' },
              { prop: BLOCK_HIDE_DESKTOP_PROP, label: 'Desktop', icon: 'i-lucide-monitor' },
            ]"
            :key="dev.prop"
            type="button"
            class="flex items-center justify-center gap-1 px-2 py-1.5 rounded-lg border text-xs font-medium transition-colors"
            :class="block.props[dev.prop] === true
              ? 'border-amber-400 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200'
              : 'border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800'"
            :aria-pressed="block.props[dev.prop] === true"
            @click="emit('update:prop', dev.prop, block.props[dev.prop] === true ? undefined : true)"
          >
            <UIcon :name="dev.icon" mode="svg" class="w-3.5 h-3.5 shrink-0" />
            <span>{{ dev.label }}</span>
          </button>
        </div>
        <p class="mt-1 text-[11px] text-gray-400">
          Highlighted devices hide this block on the live site (still visible here so you can edit it).
        </p>
      </div>

      <!-- Every block: a name to link straight to it (/page#pricing). -->
      <div class="border-t border-gray-100 dark:border-gray-800 pt-3">
        <label class="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5" for="canvas-block-anchor">Anchor</label>
        <input
          id="canvas-block-anchor"
          type="text"
          :value="block.props[BLOCK_ANCHOR_PROP] ?? ''"
          maxlength="60"
          placeholder="e.g. pricing"
          class="w-full px-3 py-1.5 text-sm rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
          @change="emit('update:prop', BLOCK_ANCHOR_PROP, normalizeBlockAnchor(($event.target as HTMLInputElement).value) || undefined)"
        >
        <p class="mt-1 text-xs text-gray-400">
          Link to this block with <code>#{{ normalizeBlockAnchor(block.props[BLOCK_ANCHOR_PROP]) || 'pricing' }}</code> at the end of the page's address.
        </p>
      </div>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import type { FieldSchema, SelectOption, SpacingValue } from '../types'
import { useCanvasHost } from '../host'
import RichTextInput from './RichTextInput.vue'
import FieldImages from './FieldImages.vue'
import FieldList from './FieldList.vue'
import FieldIconPicker from './FieldIconPicker.vue'
import FieldSourceSelect from './FieldSourceSelect.vue'
import AiAlternativesPicker from './AiAlternativesPicker.vue'
import MediaLibraryPickerButton from './MediaLibraryPickerButton.vue'
import { useAiImprove, AI_IMPROVE_ACTIONS, type AiInstruction } from './useAiImprove'
import { normalizeImageValue } from '../utils/json'
import type { PickedMedia } from '../utils/gallery'

// Explicit name so this component can reference itself recursively in its own template
// (the 'list' field type renders each item's sub-fields via nested <FieldRenderer>s,
// via FieldList.vue) — Vue infers a recursive self-reference from the SFC filename
// already, but being explicit here avoids depending on that inference surviving a
// future build tool change.
defineOptions({ name: 'FieldRenderer' })

const props = defineProps<{
  field: FieldSchema
  modelValue: unknown
  context?: Record<string, unknown>
}>()

const emit = defineEmits<{
  'update:modelValue': [value: unknown]
  /** An image field's library pick, so the panel can fill the block's alt/caption fields. */
  'picked': [file: PickedMedia]
}>()

function update(val: unknown) {
  emit('update:modelValue', val)
}

// A cleared number field is blank (null), not 0: "blank" means something for some fields
// (an appointment price left blank is free).
function numberOrBlank(raw: string): number | null {
  if (raw.trim() === '') return null
  const n = Number(raw)
  return Number.isFinite(n) ? n : null
}

const spacing = computed(() => {
  const v = props.modelValue as SpacingValue | undefined
  return v ?? { top: 0, right: 0, bottom: 0, left: 0, unit: 'px' }
})

function updateSpacing(key: keyof SpacingValue, raw: unknown) {
  const val = key === 'unit' ? raw : Number(raw)
  update({ ...spacing.value, [key]: val })
}

// ── Color + transparency ─────────────────────────────────────────────────────
function parseColorWithAlpha(raw: unknown): { hex: string; alpha: number } {
  const s = String(raw ?? '').trim()
  const hex6 = /^#([0-9a-f]{6})$/i.exec(s)
  if (hex6) return { hex: `#${hex6[1]!.toLowerCase()}`, alpha: 100 }
  const hex8 = /^#([0-9a-f]{6})([0-9a-f]{2})$/i.exec(s)
  if (hex8) return { hex: `#${hex8[1]!.toLowerCase()}`, alpha: Math.round((Number.parseInt(hex8[2]!, 16) / 255) * 100) }
  const rgba = /^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(s)
  if (rgba) {
    const toHex = (n: string) => Math.max(0, Math.min(255, Number(n))).toString(16).padStart(2, '0')
    const a = rgba[4] !== undefined ? Math.max(0, Math.min(1, Number(rgba[4]))) : 1
    return { hex: `#${toHex(rgba[1]!)}${toHex(rgba[2]!)}${toHex(rgba[3]!)}`, alpha: Math.round(a * 100) }
  }
  return { hex: '#ffffff', alpha: 100 }
}

function formatColorWithAlpha(hex: string, alpha: number): string {
  const clamped = Math.max(0, Math.min(100, Math.round(alpha)))
  if (clamped >= 100) return hex
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex)
  if (!m) return hex
  const r = Number.parseInt(m[1]!, 16)
  const g = Number.parseInt(m[2]!, 16)
  const b = Number.parseInt(m[3]!, 16)
  return `rgba(${r}, ${g}, ${b}, ${+(clamped / 100).toFixed(2)})`
}

const colorState = computed(() => parseColorWithAlpha(props.modelValue))

// ── Select placeholder when unset ────────────────────────────────────────────
const selectValue = computed(() => {
  const raw = props.modelValue
  if (raw !== undefined && raw !== null && raw !== '') return String(raw)
  if (props.field.default !== undefined && props.field.default !== null && props.field.default !== '') return String(props.field.default)
  return ''
})
const selectHasEmptyOption = computed(() => (props.field.options ?? []).some(o => o.value === ''))

// ── AI text improvement ───────────────────────────────────────────────────────

const { aiLoading, aiAlternatives, aiError, showAiMenu, triggerAi: runAiImprove, noteApplied, dismissAlternatives } = useAiImprove()
const aiActions = AI_IMPROVE_ACTIONS

function triggerAi(instruction: AiInstruction) {
  runAiImprove(instruction, String(props.modelValue ?? ''))
}

function applyAlternative(alt: string) {
  update(alt)
  noteApplied()
  dismissAlternatives()
}

// ── Page URL picker (for url fields without mediaKind) ───────────────────────
const host = useCanvasHost()
const showPagePicker = ref(false)
const pageOptions = ref<SelectOption[] | null>(null)
const pagePickerLoading = ref(false)

async function togglePagePicker() {
  showPagePicker.value = !showPagePicker.value
  if (showPagePicker.value && pageOptions.value === null && host.listFieldOptions) {
    pagePickerLoading.value = true
    try {
      pageOptions.value = await host.listFieldOptions('pages')
    }
    catch {
      pageOptions.value = []
    }
    finally {
      pagePickerLoading.value = false
    }
  }
}

function pickPage(path: string) {
  update(path)
  showPagePicker.value = false
}
</script>

<template>
  <!-- Picked from the site's own data (a form, taxonomy, product, tier…) -->
  <FieldSourceSelect v-if="field.source" :field="field" :model-value="modelValue" :context="context" @update:model-value="update" />

  <!-- Text / URL -->
  <div v-else-if="field.type === 'text' || field.type === 'url'" class="space-y-1.5">
    <div class="flex gap-1">
      <input
        :value="(modelValue as string) ?? ''"
        :placeholder="field.placeholder"
        class="flex-1 px-3 py-1.5 text-sm rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500"
        @input="update(($event.target as HTMLInputElement).value)"
      >
      <!-- AI button (only for text-like fields with content) -->
      <div v-if="field.type === 'text'" class="relative">
        <button
          type="button"
          aria-label="Improve with AI"
          title="Improve with AI"
          :disabled="aiLoading || !String(modelValue ?? '').trim()"
          class="h-full px-2 rounded-md border border-gray-200 dark:border-gray-700 text-gray-400 hover:text-primary-500 hover:border-primary-400 disabled:opacity-30 transition-colors"
          @click.stop="showAiMenu = !showAiMenu"
        >
          <UIcon v-if="aiLoading" name="i-lucide-loader-2" mode="svg" class="w-3.5 h-3.5 animate-spin block" />
          <UIcon v-else name="i-lucide-sparkles" mode="svg" class="w-3.5 h-3.5 block" />
        </button>
        <div
          v-if="showAiMenu"
          class="absolute right-0 top-full mt-1 z-50 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-700 rounded-lg shadow-lg overflow-hidden"
          style="min-width: 130px;"
        >
          <button
            v-for="action in aiActions"
            :key="action.value"
            type="button"
            class="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-left text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
            @click="triggerAi(action.value)"
          >
            <span>{{ action.icon }}</span>{{ action.label }}
          </button>
        </div>
      </div>
    </div>

    <MediaLibraryPickerButton
      v-if="field.type === 'url' && field.mediaKind"
      :kind="field.mediaKind"
      label="Choose from library"
      @select="update($event.url)"
    />

    <div v-else-if="field.type === 'url' && host.listFieldOptions" class="space-y-1">
      <button
        type="button"
        class="inline-flex items-center gap-1 text-xs text-primary-600 dark:text-primary-400 hover:underline"
        @click="togglePagePicker"
      >
        <UIcon name="i-lucide-file-text" mode="svg" class="w-3 h-3" />
        {{ showPagePicker ? 'Hide site pages' : 'Pick a site page' }}
      </button>
      <select
        v-if="showPagePicker"
        :disabled="pagePickerLoading"
        class="w-full px-2.5 py-1 text-xs rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500"
        @change="pickPage(($event.target as HTMLSelectElement).value)"
      >
        <option value="">{{ pagePickerLoading ? 'Loading pages…' : (pageOptions?.length ? 'Choose a page…' : 'No pages found') }}</option>
        <option v-for="opt in pageOptions ?? []" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
      </select>
    </div>

    <AiAlternativesPicker
      :alternatives="aiAlternatives"
      :error="aiError"
      line-clamp
      @select="applyAlternative"
      @dismiss="dismissAlternatives()"
    />
  </div>

  <!-- Textarea -->
  <div v-else-if="field.type === 'textarea'" class="space-y-1.5">
    <textarea
      :value="(modelValue as string) ?? ''"
      :placeholder="field.placeholder"
      :rows="field.rows ?? 3"
      class="w-full px-3 py-1.5 text-sm rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 resize-y"
      @input="update(($event.target as HTMLTextAreaElement).value)"
    />
    <!-- AI row below textarea -->
    <div v-if="String(modelValue ?? '').trim()" class="flex flex-wrap gap-1">
      <button
        v-for="action in aiActions"
        :key="action.value"
        type="button"
        :disabled="aiLoading"
        class="inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded border border-gray-200 dark:border-gray-700 text-gray-500 dark:text-gray-400 hover:border-primary-400 hover:text-primary-600 disabled:opacity-40 transition-colors"
        @click="triggerAi(action.value)"
      >
        <UIcon v-if="aiLoading" name="i-lucide-loader-2" mode="svg" class="w-2.5 h-2.5 animate-spin" />
        {{ action.icon }} {{ action.label }}
      </button>
    </div>

    <AiAlternativesPicker
      class="mt-1"
      :alternatives="aiAlternatives"
      :error="aiError"
      @select="applyAlternative"
      @dismiss="dismissAlternatives()"
    />
  </div>

  <!-- Rich text — contenteditable WYSIWYG -->
  <div v-else-if="field.type === 'richtext'">
    <RichTextInput
      :model-value="(modelValue as string) ?? ''"
      @update:model-value="update($event)"
    />
  </div>

  <!-- Number -->
  <div v-else-if="field.type === 'number'">
    <input
      type="number"
      :value="(modelValue as number | null) ?? field.default ?? ''"
      :min="field.min"
      :max="field.max"
      :step="field.step ?? 1"
      class="w-full px-3 py-1.5 text-sm rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500"
      @input="update(numberOrBlank(($event.target as HTMLInputElement).value))"
    >
  </div>

  <!-- Color: blank = the theme's colour (blocks fall back to the site's accent) -->
  <div v-else-if="field.type === 'color'" class="space-y-1.5">
    <div class="flex items-center gap-2">
      <input
        type="color"
        :value="colorState.hex"
        class="h-8 w-10 cursor-pointer rounded border border-gray-200 dark:border-gray-700 p-0.5 bg-white"
        :aria-label="`${field.label}: pick a colour`"
        @input="update(formatColorWithAlpha(($event.target as HTMLInputElement).value, colorState.alpha))"
      >
      <input
        type="text"
        :value="(modelValue as string) ?? ''"
        maxlength="100"
        placeholder="Theme colour"
        :aria-label="field.label"
        class="flex-1 min-w-0 px-3 py-1.5 text-sm rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500 font-mono"
        @change="update(($event.target as HTMLInputElement).value.trim())"
      >
      <button
        v-if="modelValue"
        type="button"
        class="text-xs text-gray-500 hover:text-primary-600 shrink-0"
        title="Use the theme's colour"
        @click="update('')"
      >
        Reset
      </button>
    </div>
    <div v-if="modelValue" class="flex items-center gap-2 text-xs text-gray-500">
      <span class="shrink-0">Opacity</span>
      <input
        type="range"
        min="0"
        max="100"
        step="5"
        :value="colorState.alpha"
        :aria-label="`${field.label} opacity`"
        class="flex-1 accent-primary-600"
        @input="update(formatColorWithAlpha(colorState.hex, Number(($event.target as HTMLInputElement).value)))"
      >
      <span class="w-8 text-right tabular-nums">{{ colorState.alpha }}%</span>
    </div>
  </div>

  <!-- Icon picker -->
  <FieldIconPicker
    v-else-if="field.type === 'icon'"
    :model-value="modelValue"
    :label="field.label"
    :placeholder="field.placeholder"
    @update:model-value="update"
  />

  <!-- Select -->
  <div v-else-if="field.type === 'select'">
    <select
      :value="selectValue"
      class="w-full px-3 py-1.5 text-sm rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500"
      @change="update(($event.target as HTMLSelectElement).value)"
    >
      <option v-if="!selectHasEmptyOption && selectValue === ''" value="" disabled>Choose…</option>
      <option
        v-for="opt in field.options"
        :key="opt.value"
        :value="opt.value"
      >
        {{ opt.label }}
      </option>
    </select>
  </div>

  <!-- Toggle -->
  <div v-else-if="field.type === 'toggle'">
    <button
      type="button"
      role="switch"
      :aria-checked="Boolean(modelValue ?? field.whenUnset)"
      class="relative inline-flex h-5 w-9 items-center rounded-full transition-colors focus:outline-none focus:ring-2 focus:ring-primary-500 focus:ring-offset-1"
      :class="(modelValue ?? field.whenUnset) ? 'bg-primary-600' : 'bg-gray-300 dark:bg-gray-600'"
      @click="update(!(modelValue ?? field.whenUnset))"
    >
      <span
        class="inline-block h-3.5 w-3.5 translate-x-0.5 rounded-full bg-white shadow transition-transform duration-150"
        :class="(modelValue ?? field.whenUnset) ? 'translate-x-[18px]' : ''"
      />
    </button>
  </div>

  <!-- Image URL -->
  <div v-else-if="field.type === 'image'" class="space-y-2">
    <div class="flex gap-2">
      <input
        :value="normalizeImageValue(modelValue).url"
        placeholder="https://example.com/image.jpg"
        class="flex-1 min-w-0 px-3 py-1.5 text-sm rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500"
        @input="update({ url: ($event.target as HTMLInputElement).value })"
      >
      <MediaLibraryPickerButton @select="f => { update({ url: f.url, width: f.width, height: f.height, focalX: f.focalX, focalY: f.focalY }); emit('picked', f) }" />
    </div>
    <img
      v-if="normalizeImageValue(modelValue).url"
      :src="normalizeImageValue(modelValue).url"
      class="h-20 w-full object-cover rounded-md border border-gray-200 dark:border-gray-700"
    >
  </div>

  <!-- Multi-image list (gallery) -->
  <FieldImages
    v-else-if="field.type === 'images'"
    :model-value="modelValue as string"
    @update:model-value="update"
  />

  <!-- Generic list (structured objects or plain strings) -->
  <FieldList
    v-else-if="field.type === 'list'"
    :field="field"
    :model-value="modelValue as string"
    @update:model-value="update"
  />

  <!-- Spacing -->
  <div v-else-if="field.type === 'spacing'" class="space-y-2">
    <div class="grid grid-cols-4 gap-1.5 text-center">
      <div v-for="side in (['top', 'right', 'bottom', 'left'] as const)" :key="side">
        <label class="block text-xs text-gray-400 mb-0.5 capitalize">{{ side }}</label>
        <input
          type="number"
          :value="spacing[side]"
          min="0"
          class="w-full px-1.5 py-1 text-sm text-center rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-1 focus:ring-primary-500"
          @input="updateSpacing(side, ($event.target as HTMLInputElement).value)"
        >
      </div>
    </div>
    <select
      :value="spacing.unit"
      class="w-full px-2 py-1 text-xs rounded border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none"
      @change="updateSpacing('unit', ($event.target as HTMLSelectElement).value)"
    >
      <option value="px">px</option>
      <option value="rem">rem</option>
      <option value="%">%</option>
    </select>
  </div>
</template>

<style scoped>
input:not([type="color"]):not([type="checkbox"]):not([type="radio"]),
textarea,
select {
  color: #111827 !important;
  background-color: #ffffff !important;
  border-color: #e5e7eb !important;
}

:where(.dark) input:not([type="color"]):not([type="checkbox"]):not([type="radio"]),
:where(.dark) textarea,
:where(.dark) select {
  color: #f3f4f6 !important;
  background-color: #111827 !important;
  border-color: #374151 !important;
}
</style>

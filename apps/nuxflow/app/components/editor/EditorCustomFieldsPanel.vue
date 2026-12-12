<script setup lang="ts">
import type { CustomFieldDef, CustomFieldRelation, CustomFieldRepeaterRow, CustomFieldValues } from '#shared/lib/custom-fields'

// The content type's own fields (Admin → Content types) in the editor sidebar: price,
// bedrooms, media, linked items, rich text, repeating groups… Saved with the item.
// Required ones only have to be filled in to publish; the server checks them again.

const props = defineProps<{ defs: CustomFieldDef[]; disabled?: boolean }>()
const values = defineModel<CustomFieldValues>({ required: true })

function set(key: string, value: unknown) {
  const empty = value === '' || value === null || value === undefined || (Array.isArray(value) && !value.length)
  const rest = Object.fromEntries(Object.entries(values.value).filter(([k]) => k !== key))
  values.value = empty ? rest : { ...rest, [key]: value as CustomFieldValues[string] }
}

function numberText(key: string): string {
  const v = values.value[key]
  return v === undefined ? '' : String(v)
}

function setNumber(key: string, text: string | number) {
  const t = String(text).trim()
  if (!t) return set(key, undefined)
  const n = Number(t.replace(/,/g, ''))
  set(key, Number.isFinite(n) ? n : t)
}

function toggleOption(key: string, option: string, on: boolean) {
  const current = Array.isArray(values.value[key]) ? values.value[key] as string[] : []
  set(key, on ? [...current, option] : current.filter(o => o !== option))
}

const selectItems = (def: CustomFieldDef) => (def.options ?? []).map(o => ({ label: o, value: o }))
const hasDefs = computed(() => props.defs.length > 0)

// ── Media picker modal ───────────────────────────────────────────────────────
const mediaPickerKey = ref<string | null>(null)
const showMediaPicker = computed({
  get: () => mediaPickerKey.value !== null,
  set: (v: boolean) => { if (!v) mediaPickerKey.value = null },
})
function isImageUrl(url: string): boolean {
  return /\.(?:jpe?g|png|gif|webp|avif|svg)(?:[?#]|$)/i.test(url)
}
function onMediaPicked(file: { url: string }) {
  if (mediaPickerKey.value) set(mediaPickerKey.value, file.url)
  mediaPickerKey.value = null
}

// ── Relation (link to another content item) picker ───────────────────────────
interface ContentItemSummary { id: string; slug: string; title: string; typeSlug?: string; type?: { slug?: string } }
const relationPickerKey = ref<string | null>(null)
const showRelationPicker = computed({
  get: () => relationPickerKey.value !== null,
  set: (v: boolean) => { if (!v) relationPickerKey.value = null },
})
const relationSearch = ref('')
const relationItems = ref<CustomFieldRelation[]>([])
const relationLoading = ref(false)

async function openRelationPicker(key: string) {
  relationPickerKey.value = key
  relationSearch.value = ''
  if (relationItems.value.length) return
  relationLoading.value = true
  try {
    const url: string = '/api/v1/content'
    const data = await $fetch<{ items: ContentItemSummary[] }>(url, { query: { limit: 200 } })
    relationItems.value = (data.items ?? []).map((item) => {
      const typeSlug = item.typeSlug ?? item.type?.slug ?? 'page'
      const path = item.slug === 'home' && typeSlug === 'page'
        ? '/'
        : typeSlug === 'post'
          ? `/blog/${item.slug}`
          : typeSlug === 'page'
            ? `/${item.slug}`
            : `/${typeSlug}/${item.slug}`
      return { id: item.id, title: item.title, path }
    })
  }
  catch {
    relationItems.value = []
  }
  finally {
    relationLoading.value = false
  }
}

const filteredRelationItems = computed(() => {
  const q = relationSearch.value.trim().toLowerCase()
  if (!q) return relationItems.value
  return relationItems.value.filter(i => i.title.toLowerCase().includes(q) || i.path.toLowerCase().includes(q))
})

function pickRelation(item: CustomFieldRelation) {
  if (relationPickerKey.value) set(relationPickerKey.value, item)
  relationPickerKey.value = null
}

function relationValue(key: string): CustomFieldRelation | null {
  const v = values.value[key]
  if (v && typeof v === 'object' && !Array.isArray(v) && 'path' in v) return v as CustomFieldRelation
  return null
}

// ── Repeater rows ────────────────────────────────────────────────────────────
function repeaterRows(key: string): CustomFieldRepeaterRow[] {
  const v = values.value[key]
  return Array.isArray(v) ? v as CustomFieldRepeaterRow[] : []
}

function addRepeaterRow(key: string) {
  set(key, [...repeaterRows(key), {}])
}

function removeRepeaterRow(key: string, idx: number) {
  const next = repeaterRows(key).filter((_, i) => i !== idx)
  set(key, next.length ? next : undefined)
}

function updateRepeaterCell(key: string, idx: number, subKey: string, subType: string, raw: string | number) {
  const next = repeaterRows(key).map((row, i) => {
    if (i !== idx) return row
    const text = String(raw).trim()
    if (!text) {
      return Object.fromEntries(Object.entries(row).filter(([k]) => k !== subKey))
    }
    const val = subType === 'number'
      ? (() => {
          const n = Number(text.replace(/,/g, ''))
          return Number.isFinite(n) ? n : text
        })()
      : text
    return { ...row, [subKey]: val }
  })
  set(key, next)
}
</script>

<template>
  <div v-if="hasDefs" class="space-y-3">
    <p class="text-xs font-semibold text-gray-400 uppercase tracking-wide">Details</p>
    <template v-for="def in defs" :key="def.key">
      <!-- Several choices: a fieldset, so each checkbox is named by its own option. -->
      <fieldset v-if="def.type === 'multiselect'" class="space-y-1 text-xs">
        <legend class="mb-1 font-medium text-gray-700 dark:text-gray-200">
          {{ def.label }}<span v-if="def.required" class="ml-0.5 text-red-500">*</span>
        </legend>
        <UCheckbox
          v-for="option in def.options ?? []"
          :key="option"
          :label="option"
          :model-value="Array.isArray(values[def.key]) && (values[def.key] as string[]).includes(option)"
          :disabled="disabled"
          @update:model-value="toggleOption(def.key, option, $event === true)"
        />
      </fieldset>

      <!-- Repeating group -->
      <fieldset v-else-if="def.type === 'repeater'" class="space-y-2 text-xs">
        <div class="flex items-center justify-between">
          <legend class="font-medium text-gray-700 dark:text-gray-200">
            {{ def.label }}<span v-if="def.required" class="ml-0.5 text-red-500">*</span>
          </legend>
          <UButton size="xs" variant="outline" icon="i-lucide-plus" :disabled="disabled" @click="addRepeaterRow(def.key)">
            Add row
          </UButton>
        </div>
        <div
          v-for="(row, rIdx) in repeaterRows(def.key)"
          :key="rIdx"
          class="rounded-md border border-gray-200 dark:border-gray-800 p-2 space-y-1.5 bg-gray-50/50 dark:bg-gray-900/30"
        >
          <div class="flex items-center justify-between">
            <span class="text-[11px] text-gray-400">Row {{ rIdx + 1 }}</span>
            <UButton size="xs" variant="ghost" color="error" icon="i-lucide-x" :disabled="disabled" aria-label="Remove row" @click="removeRepeaterRow(def.key, rIdx)" />
          </div>
          <div v-for="sf in def.subFields ?? []" :key="sf.key" class="space-y-0.5">
            <label class="block text-[11px] text-gray-500">{{ sf.label }}</label>
            <UInput
              :type="sf.type === 'url' ? 'url' : sf.type === 'email' ? 'email' : 'text'"
              :inputmode="sf.type === 'number' ? 'decimal' : undefined"
              :model-value="row[sf.key] !== undefined ? String(row[sf.key]) : ''"
              :disabled="disabled"
              size="xs"
              class="w-full"
              @update:model-value="updateRepeaterCell(def.key, rIdx, sf.key, sf.type, $event)"
            />
          </div>
        </div>
      </fieldset>

      <UFormField
        v-else
        :label="def.label"
        :required="def.required"
        class="text-xs"
      >
        <UTextarea
          v-if="def.type === 'textarea'"
          :model-value="String(values[def.key] ?? '')"
          :disabled="disabled"
          :rows="3"
          class="w-full text-sm"
          @update:model-value="set(def.key, $event)"
        />
        <div v-else-if="def.type === 'richtext'" class="space-y-1">
          <UTextarea
            :model-value="String(values[def.key] ?? '')"
            :disabled="disabled"
            :rows="4"
            placeholder="Supports basic HTML formatting (<b>, <i>, <a href>, <ul>…)"
            class="w-full text-sm font-mono"
            @update:model-value="set(def.key, $event)"
          />
        </div>
        <div v-else-if="def.type === 'media'" class="space-y-1.5">
          <div class="flex gap-1.5">
            <UInput
              :model-value="String(values[def.key] ?? '')"
              :disabled="disabled"
              placeholder="Image or file URL…"
              class="flex-1 text-sm"
              @update:model-value="set(def.key, $event)"
            />
            <UButton size="xs" variant="outline" icon="i-lucide-image" :disabled="disabled" @click="mediaPickerKey = def.key">
              Library
            </UButton>
          </div>
          <img
            v-if="typeof values[def.key] === 'string' && isImageUrl(String(values[def.key]))"
            :src="String(values[def.key])"
            :alt="def.label"
            class="h-20 w-full rounded object-cover border border-gray-200 dark:border-gray-800"
          >
        </div>
        <div v-else-if="def.type === 'relation'" class="flex items-center gap-1.5">
          <div v-if="relationValue(def.key)" class="flex-1 min-w-0 px-2.5 py-1.5 rounded border border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-900 text-xs truncate">
            <span class="font-medium text-gray-900 dark:text-white">{{ relationValue(def.key)!.title }}</span>
            <span class="text-gray-400 ml-1">{{ relationValue(def.key)!.path }}</span>
          </div>
          <UButton size="xs" variant="outline" icon="i-lucide-link" :disabled="disabled" @click="openRelationPicker(def.key)">
            {{ relationValue(def.key) ? 'Change' : 'Choose item' }}
          </UButton>
          <UButton v-if="relationValue(def.key)" size="xs" variant="ghost" color="neutral" icon="i-lucide-x" :disabled="disabled" aria-label="Clear link" @click="set(def.key, undefined)" />
        </div>
        <UInput
          v-else-if="def.type === 'number'"
          :model-value="numberText(def.key)"
          :disabled="disabled"
          inputmode="decimal"
          class="w-full text-sm"
          @update:model-value="setNumber(def.key, $event)"
        >
          <template v-if="def.prefix" #leading><span class="text-xs text-gray-400">{{ def.prefix }}</span></template>
          <template v-if="def.suffix" #trailing><span class="text-xs text-gray-400">{{ def.suffix }}</span></template>
        </UInput>
        <USwitch
          v-else-if="def.type === 'boolean'"
          :model-value="values[def.key] === true"
          :disabled="disabled"
          :aria-label="def.label"
          @update:model-value="set(def.key, $event ? true : undefined)"
        />
        <USelect
          v-else-if="def.type === 'select'"
          :model-value="(values[def.key] as string | undefined)"
          :items="selectItems(def)"
          :disabled="disabled"
          placeholder="Choose…"
          class="w-full text-sm"
          @update:model-value="set(def.key, $event)"
        />
        <UInput
          v-else-if="def.type === 'date'"
          type="date"
          :model-value="String(values[def.key] ?? '')"
          :disabled="disabled"
          class="w-full text-sm"
          @update:model-value="set(def.key, $event)"
        />
        <UInput
          v-else
          :type="def.type === 'url' ? 'url' : def.type === 'email' ? 'email' : 'text'"
          :placeholder="def.type === 'url' ? 'https://' : def.type === 'email' ? 'name@example.com' : undefined"
          :model-value="String(values[def.key] ?? '')"
          :disabled="disabled"
          class="w-full text-sm"
          @update:model-value="set(def.key, $event)"
        />
      </UFormField>
    </template>
    <p v-if="defs.some(d => d.required)" class="text-xs text-gray-400">Fields marked * must be filled in to publish.</p>

    <UModal v-model:open="showMediaPicker" title="Choose Media">
      <template #body>
        <EditorMediaPicker kind="any" @select="onMediaPicked" />
      </template>
    </UModal>

    <UModal v-model:open="showRelationPicker" title="Link to another item">
      <template #body>
        <div class="space-y-3">
          <UInput v-model="relationSearch" icon="i-lucide-search" placeholder="Search pages and posts…" class="w-full" />
          <p v-if="relationLoading" class="text-xs text-gray-400 text-center py-4">Loading…</p>
          <p v-else-if="!filteredRelationItems.length" class="text-xs text-gray-400 text-center py-4">No matching items</p>
          <ul v-else class="max-h-72 overflow-y-auto divide-y divide-gray-100 dark:divide-gray-800 rounded border border-gray-200 dark:border-gray-800">
            <li v-for="item in filteredRelationItems" :key="item.id">
              <button
                type="button"
                class="w-full text-left px-3 py-2 text-sm hover:bg-gray-50 dark:hover:bg-gray-800 flex items-center justify-between gap-2"
                @click="pickRelation(item)"
              >
                <span class="font-medium text-gray-900 dark:text-white truncate">{{ item.title }}</span>
                <span class="text-xs text-gray-400 shrink-0">{{ item.path }}</span>
              </button>
            </li>
          </ul>
        </div>
      </template>
    </UModal>
  </div>
</template>

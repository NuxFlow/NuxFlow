<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import type { CanvasBlockData } from '../types'
import { getBlockDefinition } from '../blocks/definitions'
import { useCanvasHost } from '../host'
import FieldRenderer from './FieldRenderer.vue'
import { globalTemplates, loadGlobalTemplates, setGlobalTemplate } from './globalTemplates'

/**
 * Edits a global block once for every page that uses it (BUG-011). The page itself
 * isn't changed: its `canvas-global` block only points at the template, which this saves
 * straight away through `CanvasHost.updateTemplate()`.
 */
const props = defineProps<{ templateId: string }>()
const emit = defineEmits<{
  close: []
  saved: [entry: { id: string; name: string }]
}>()

const host = useCanvasHost()
const loading = ref(true)
const saving = ref(false)
const error = ref('')
const name = ref('')
const blocks = ref<CanvasBlockData[]>([])

onMounted(async () => {
  await loadGlobalTemplates(host, true)
  const entry = globalTemplates.get(props.templateId)
  if (entry) {
    name.value = entry.name
    blocks.value = JSON.parse(JSON.stringify(entry.blocks)) as CanvasBlockData[]
  } else {
    error.value = 'This global block no longer exists. Detach or delete it on this page.'
  }
  loading.value = false
})

/** Every block in the template, nested ones included, in page order. */
const editable = computed(() => {
  const out: Array<{ block: CanvasBlockData; depth: number }> = []
  const walk = (list: CanvasBlockData[], depth: number) => {
    for (const b of list) {
      out.push({ block: b, depth })
      for (const slot of Object.values(b.children ?? {})) walk(slot, depth + 1)
    }
  }
  walk(blocks.value, 0)
  return out
})

function fieldsFor(block: CanvasBlockData) {
  const def = getBlockDefinition(block.type)
  return (def?.fields ?? []).filter(f => !f.condition || f.condition(block.props))
}

function setProp(block: CanvasBlockData, key: string, value: unknown) {
  block.props = { ...block.props, [key]: value }
}

async function save() {
  const trimmed = name.value.trim()
  if (!trimmed || saving.value || !host.updateTemplate) return
  saving.value = true
  error.value = ''
  try {
    const plain = JSON.parse(JSON.stringify(blocks.value)) as Array<Record<string, unknown>>
    const saved = await host.updateTemplate(props.templateId, { name: trimmed, blocks: plain })
    setGlobalTemplate(props.templateId, { name: saved.name, blocks: saved.blocks as unknown as CanvasBlockData[] })
    emit('saved', { id: props.templateId, name: saved.name })
    emit('close')
  } catch (e) {
    error.value = e instanceof Error ? e.message : 'Could not save the global block'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" @click.self="emit('close')">
    <div
      class="bg-white dark:bg-gray-900 rounded-xl shadow-2xl w-full max-w-lg max-h-[85vh] flex flex-col overflow-hidden"
      role="dialog"
      aria-modal="true"
      aria-labelledby="global-block-edit-title"
      data-testid="global-block-edit"
    >
      <div class="flex items-center justify-between px-5 py-3.5 border-b border-gray-200 dark:border-gray-800">
        <h2 id="global-block-edit-title" class="text-sm font-semibold text-gray-900 dark:text-white flex items-center gap-2">
          <UIcon name="i-lucide-globe" mode="svg" class="w-4 h-4 text-primary-500" />
          Edit global block
        </h2>
        <button type="button" class="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300" aria-label="Close" @click="emit('close')">
          <UIcon name="i-lucide-x" mode="svg" class="w-4 h-4" />
        </button>
      </div>

      <div class="flex-1 overflow-y-auto px-5 py-4 space-y-4">
        <p class="text-xs text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-950/40 rounded-lg px-3 py-2">
          Saving changes this block on every page that uses it, published pages included, straight away.
        </p>
        <div v-if="loading" class="flex items-center gap-2 text-sm text-gray-500">
          <UIcon name="i-lucide-loader-2" mode="svg" class="w-4 h-4 animate-spin" /> Loading…
        </div>
        <template v-else-if="blocks.length">
          <div>
            <label class="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5" for="global-block-name">Name</label>
            <input
              id="global-block-name"
              v-model="name"
              type="text"
              maxlength="120"
              class="w-full px-3 py-1.5 text-sm rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800 text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-primary-500"
            >
          </div>
          <section
            v-for="{ block, depth } in editable"
            :key="block.id"
            class="rounded-lg border border-gray-100 dark:border-gray-800 p-3 space-y-3"
            :style="{ marginLeft: `${depth * 12}px` }"
          >
            <p class="flex items-center gap-2 text-xs font-semibold text-gray-700 dark:text-gray-200">
              <UIcon :name="getBlockDefinition(block.type)?.icon ?? 'i-lucide-square'" mode="svg" class="w-3.5 h-3.5 text-primary-500" />
              {{ getBlockDefinition(block.type)?.name ?? block.type }}
            </p>
            <p v-if="!fieldsFor(block).length" class="text-xs text-gray-400">No settings for this block.</p>
            <div v-for="field in fieldsFor(block)" :key="field.key">
              <label class="block text-xs font-medium text-gray-600 dark:text-gray-400 mb-1.5">{{ field.label }}</label>
              <FieldRenderer
                :field="field"
                :model-value="block.props[field.key]"
                :context="block.props"
                @update:model-value="setProp(block, field.key, $event)"
              />
            </div>
          </section>
        </template>
        <p v-if="error" class="text-sm text-red-600 dark:text-red-400" role="alert">{{ error }}</p>
      </div>

      <div class="flex items-center justify-end gap-2 px-5 py-3 border-t border-gray-200 dark:border-gray-800">
        <button type="button" class="px-3 py-1.5 text-sm text-gray-600 dark:text-gray-300 hover:text-gray-900" @click="emit('close')">Cancel</button>
        <button
          type="button"
          class="px-3 py-1.5 text-sm font-medium rounded-lg bg-primary-600 text-white hover:bg-primary-700 disabled:opacity-40"
          :disabled="loading || saving || !blocks.length || !name.trim()"
          data-testid="global-block-save"
          @click="save"
        >
          {{ saving ? 'Saving…' : 'Save for every page' }}
        </button>
      </div>
    </div>
  </div>
</template>

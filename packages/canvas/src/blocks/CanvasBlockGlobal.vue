<script setup lang="ts">
import { computed, inject, onMounted } from 'vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import { canvasApiKey } from '../editor/canvasApi'
import { useCanvasHost } from '../host'
import { globalTemplates, loadGlobalTemplates } from '../editor/globalTemplates'
import CanvasBlock from '../editor/CanvasBlock.vue'

const props = withDefaults(defineProps<{
  templateId?: string
  templateName?: string
}>(), {
  templateId: '',
  templateName: 'Global block',
})

// Public pages get global blocks expanded on the server (resolveGlobalBlocks), so this
// component only renders publicly when its template is gone — then it shows nothing,
// never the editor's placeholder.
const inEditor = inject(canvasApiKey, null) !== null
const host = useCanvasHost()

onMounted(() => {
  if (inEditor) void loadGlobalTemplates(host)
})

const entry = computed(() => (props.templateId ? globalTemplates.get(props.templateId) : undefined))
const name = computed(() => entry.value?.name || props.templateName || 'Global block')
</script>

<template>
  <div v-if="inEditor" class="canvas-global relative">
    <span class="absolute top-2 left-2 z-10 inline-flex items-center gap-1 rounded-md bg-primary-600/90 px-1.5 py-0.5 text-[10px] font-semibold text-white pointer-events-none">
      <UIcon name="i-lucide-globe" mode="svg" class="w-3 h-3" />
      Global: {{ name }}
    </span>
    <!-- How it looks on the site. Not clickable: a click selects this global block, whose
         settings panel has "Edit global block". -->
    <div v-if="entry && entry.blocks.length" class="pointer-events-none" data-testid="canvas-global-preview">
      <CanvasBlock v-for="b in entry.blocks" :key="b.id" :block="b" />
    </div>
    <div v-else class="canvas-global-placeholder my-2 rounded-xl border-2 border-dashed border-primary-300 dark:border-primary-700 bg-primary-50/50 dark:bg-primary-950/30 px-5 py-6 text-center">
      <div class="inline-flex items-center gap-2 text-primary-700 dark:text-primary-300 font-semibold text-sm">
        <UIcon name="i-lucide-globe" mode="svg" class="w-4 h-4" />
        <span>{{ name }}</span>
      </div>
      <p class="text-xs text-gray-500 dark:text-gray-400 mt-1">
        Synced across every page that uses it. Select it to edit it for every page, or to detach a copy just for this page.
      </p>
    </div>
  </div>
</template>

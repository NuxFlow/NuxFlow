<script setup lang="ts">
import UIcon from '@nuxt/ui/components/Icon.vue'

withDefaults(defineProps<{
  templateId?: string
  templateName?: string
}>(), {
  templateId: '',
  templateName: 'Global block',
})
</script>

<template>
  <div class="canvas-global-placeholder my-2 rounded-xl border-2 border-dashed border-primary-300 dark:border-primary-700 bg-primary-50/50 dark:bg-primary-950/30 px-5 py-6 text-center">
    <div class="inline-flex items-center gap-2 text-primary-700 dark:text-primary-300 font-semibold text-sm">
      <UIcon name="i-lucide-globe" mode="svg" class="w-4 h-4" />
      <span>{{ templateName || 'Global block' }}</span>
    </div>
    <p class="text-xs text-gray-500 dark:text-gray-400 mt-1">
      Synced across every page that uses it. Select this block to detach it into a regular editable copy, or manage it in the Templates drawer.
    </p>
  </div>
</template>

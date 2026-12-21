<script setup lang="ts">
// The "/" menu (useSlashMenu): things to insert, shown under the cursor.
import type { SlashItem } from '~/utils/tiptap-find'

defineProps<{
  items: SlashItem[]
  /** The highlighted item. */
  active: number
  position: { top: number; left: number }
}>()

defineEmits<{
  hover: [index: number]
  pick: [item: SlashItem]
}>()
</script>

<template>
  <Teleport to="body">
    <div
      class="fixed z-50 w-60 max-h-72 overflow-y-auto rounded-lg border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 shadow-lg py-1"
      :style="{ top: `${position.top}px`, left: `${position.left}px` }"
      role="listbox"
      aria-label="Insert"
      data-testid="slash-menu"
      @mousedown.prevent
    >
      <button
        v-for="(item, i) in items"
        :key="item.id"
        type="button"
        role="option"
        :aria-selected="i === active"
        class="w-full flex items-center gap-2 px-3 py-1.5 text-sm text-left text-gray-700 dark:text-gray-200"
        :class="i === active ? 'bg-primary-50 dark:bg-primary-950/40 text-primary-700 dark:text-primary-300' : 'hover:bg-gray-50 dark:hover:bg-gray-800'"
        @mouseenter="$emit('hover', i)"
        @click="$emit('pick', item)"
      >
        <UIcon :name="item.icon" class="w-4 h-4 shrink-0" />
        {{ item.label }}
      </button>
    </div>
  </Teleport>
</template>

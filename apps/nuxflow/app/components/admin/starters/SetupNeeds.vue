<script setup lang="ts">
// "Finish setting up": what the site's pages still need before every block shows something
// (shared/lib/starter-setup.ts). Shown when a starter finishes installing and on Starter sites.
import type { SetupNeed } from '#shared/lib/starter-setup'

defineProps<{ needs: SetupNeed[] }>()
const emit = defineEmits<{ navigate: [] }>()
</script>

<template>
  <div class="space-y-3" data-testid="starter-setup-needs">
    <div>
      <p class="text-sm font-semibold text-gray-900 dark:text-white">Finish setting up</p>
      <p class="text-sm text-gray-500 dark:text-gray-400">
        Some blocks on your pages stay empty until you add what they show. Nothing is broken; visitors just won't see these parts yet.
      </p>
    </div>
    <ul class="space-y-2">
      <li
        v-for="need in needs"
        :key="need.key"
        class="flex flex-col gap-2 rounded-lg border border-gray-200 p-3 sm:flex-row sm:items-start sm:justify-between dark:border-gray-800"
      >
        <div class="min-w-0 space-y-1">
          <p class="text-sm font-medium text-gray-900 dark:text-white">{{ need.title }}</p>
          <p class="text-sm text-gray-500 dark:text-gray-400">{{ need.help }}</p>
          <p v-if="need.pages.length" class="text-xs text-gray-400 dark:text-gray-500">
            Used on: {{ need.pages.join(', ') }}
          </p>
        </div>
        <UButton :to="need.to" size="sm" variant="soft" trailing-icon="i-lucide-arrow-right" class="shrink-0" @click="emit('navigate')">
          Set up
        </UButton>
      </li>
    </ul>
  </div>
</template>

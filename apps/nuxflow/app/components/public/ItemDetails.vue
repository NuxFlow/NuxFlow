<script setup lang="ts">
import type { FieldDetail } from '#shared/lib/custom-fields'

// An item's custom fields (Admin → Content types) on its public page: "Bedrooms 3",
// "Price £250,000", "Garden Yes", media, linked items, rich text, repeating groups.
// Theme hooks: .nux-item-details, .nux-item-detail.
defineProps<{ details: FieldDetail[] }>()
</script>

<template>
  <dl v-if="details.length" class="nux-item-details grid gap-x-6 gap-y-3 rounded-xl border border-gray-200 dark:border-gray-800 p-4 sm:grid-cols-2">
    <div
      v-for="d in details"
      :key="d.key"
      class="nux-item-detail"
      :class="d.type === 'richtext' || d.type === 'repeater' ? 'sm:col-span-2' : ''"
      :data-key="d.key"
    >
      <dt class="text-xs font-medium uppercase tracking-wide text-gray-500 dark:text-gray-400">{{ d.label }}</dt>
      <dd class="mt-0.5 text-gray-900 dark:text-gray-100 whitespace-pre-line break-words">
        <img
          v-if="d.imageUrl"
          :src="d.imageUrl"
          :alt="d.label"
          loading="lazy"
          class="mt-1 max-h-48 rounded-lg object-cover"
        >
        <!-- eslint-disable-next-line vue/no-v-html -- sanitized by sanitizeCustomRichText() -->
        <div v-else-if="d.html" class="prose prose-sm dark:prose-invert max-w-none" v-html="d.html" />
        <ul v-else-if="d.rows?.length" class="mt-1 space-y-1.5 text-sm">
          <li v-for="(cells, rIdx) in d.rows" :key="rIdx" class="flex flex-wrap gap-x-4 gap-y-0.5 border-b border-gray-100 dark:border-gray-800 pb-1 last:border-0">
            <span v-for="(cell, cIdx) in cells" :key="cIdx">
              <span class="text-xs text-gray-500 dark:text-gray-400">{{ cell.label }}:</span>
              <a v-if="cell.href" :href="cell.href" target="_blank" rel="noopener nofollow" class="ml-1 text-primary-600 dark:text-primary-400 underline">{{ cell.value }}</a>
              <span v-else class="ml-1">{{ cell.value }}</span>
            </span>
          </li>
        </ul>
        <NuxtLink v-else-if="d.href && d.isInternal" :to="d.href" class="text-primary-600 dark:text-primary-400 underline">
          {{ d.text }}
        </NuxtLink>
        <a v-else-if="d.href" :href="d.href" :target="d.type === 'email' ? undefined : '_blank'" :rel="d.type === 'email' ? undefined : 'noopener nofollow'" class="text-primary-600 dark:text-primary-400 underline">
          {{ d.text }}
        </a>
        <template v-else>{{ d.text }}</template>
      </dd>
    </div>
  </dl>
</template>

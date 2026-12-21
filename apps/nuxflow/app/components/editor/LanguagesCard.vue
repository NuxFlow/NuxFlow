<script setup lang="ts">
// An item's other language versions, and (editors, originals) linking an existing page as one.
import type { ContentEditorItem } from '~/utils/content-editor-form'

defineProps<{
  itemId: string
  isNew: boolean
  item: ContentEditorItem | null | undefined
}>()

defineEmits<{ linked: [] }>()

const siteRole = useSiteRole()
</script>

<template>
  <UCard v-if="item?.languages?.length || (!isNew && !item?.sourceItemId && siteRole.can('editor'))">
    <template #header>
      <p class="text-sm font-semibold">Languages</p>
    </template>
    <p class="text-xs text-gray-500 mb-2">
      This is the <strong>{{ item?.sourceItemId ? 'translation' : 'original' }}</strong>{{ item?.locale ? ` (${item.locale})` : '' }}.
    </p>
    <ul class="space-y-1">
      <li v-for="lang in item?.languages ?? []" :key="lang.id" class="flex items-center justify-between gap-2 text-sm">
        <NuxtLink :to="`/admin/content/${lang.id}`" class="truncate text-primary-600 dark:text-primary-400 hover:underline">
          {{ lang.locale ?? '?' }} · {{ lang.title }}
        </NuxtLink>
        <span class="flex items-center gap-1 shrink-0">
          <UBadge v-if="lang.isOriginal" size="xs" variant="soft" color="neutral">Original</UBadge>
          <UBadge size="xs" variant="soft" :color="lang.status === 'published' ? 'success' : 'neutral'" class="capitalize">{{ lang.status }}</UBadge>
        </span>
      </li>
    </ul>
    <EditorLinkTranslation
      v-if="!isNew && !item?.sourceItemId && siteRole.can('editor')"
      :item-id="itemId"
      :type-slug="item?.typeSlug ?? 'page'"
      :source-locale="item?.locale ?? null"
      @linked="$emit('linked')"
    />
  </UCard>
</template>

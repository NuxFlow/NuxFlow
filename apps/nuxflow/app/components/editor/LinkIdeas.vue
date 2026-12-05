<script setup lang="ts">
// Internal-link ideas (SEO audit C8): pages about this page's topic it could link to, and
// pages mentioning the topic that could link here. Only suggestions: the person adds the
// links in the editor. Uses the saved page and the focus keyword as typed.
import type { LinkIdeasResponse } from '#shared/lib/link-ideas-types'

const props = defineProps<{ contentId: string; topic?: string }>()

const { run, isRunning } = useAdminAction()
const toast = useToast()
const ideas = ref<LinkIdeasResponse | null>(null)

async function find() {
  const result = await run(() => $fetch<LinkIdeasResponse>('/_nuxflow/link-ideas', {
    query: { item: props.contentId, topic: props.topic?.trim() || undefined },
  }), { errorTitle: "Couldn't find link ideas", key: 'ideas' })
  if (result) ideas.value = result
}

async function copy(path: string) {
  await navigator.clipboard.writeText(path)
  toast.add({ title: `Copied ${path}`, color: 'success' })
}
</script>

<template>
  <div class="pt-2 border-t border-gray-100 dark:border-gray-800" data-testid="link-ideas">
    <div class="flex items-center justify-between mb-2">
      <p class="text-xs font-semibold text-gray-500 uppercase tracking-wide">Internal links</p>
      <UButton size="xs" variant="ghost" icon="i-lucide-link" :loading="isRunning('ideas')" @click="find">
        {{ ideas ? 'Look again' : 'Find link ideas' }}
      </UButton>
    </div>
    <p v-if="!ideas" class="text-xs text-gray-500">Find published pages about "{{ topic?.trim() || 'this page\'s topic' }}" to link to, and pages that could link here.</p>
    <div v-else class="space-y-3 text-xs">
      <div>
        <p class="font-medium text-gray-700 dark:text-gray-300 mb-1">Link to these pages</p>
        <p v-if="!ideas.linkTo.length" class="text-gray-500">No other pages about "{{ ideas.topic }}" that this page doesn't already link to.</p>
        <ul v-else class="space-y-1.5">
          <li v-for="p in ideas.linkTo" :key="p.id" class="flex items-start gap-2">
            <div class="min-w-0 flex-1">
              <p class="truncate font-medium">{{ p.title }}</p>
              <p class="truncate text-gray-400">{{ p.path }}</p>
            </div>
            <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-copy" :aria-label="`Copy ${p.path}`" @click="copy(p.path)" />
          </li>
        </ul>
      </div>
      <div>
        <p class="font-medium text-gray-700 dark:text-gray-300 mb-1">Pages that could link here</p>
        <p v-if="!ideas.linkFrom.length" class="text-gray-500">No other page mentions "{{ ideas.topic }}" without linking here already.</p>
        <ul v-else class="space-y-2">
          <li v-for="p in ideas.linkFrom" :key="p.id" class="rounded-md bg-gray-50 dark:bg-gray-900 p-2">
            <NuxtLink :to="`/admin/content/${p.id}`" target="_blank" class="font-medium hover:text-primary-500">{{ p.title }}</NuxtLink>
            <p class="mt-0.5 text-gray-500">
              <template v-for="(piece, i) in p.snippet" :key="i">
                <mark v-if="piece.mark" class="bg-primary-100 dark:bg-primary-900/50 text-inherit rounded px-0.5">{{ piece.text }}</mark>
                <template v-else>{{ piece.text }}</template>
              </template>
            </p>
          </li>
        </ul>
      </div>
      <p class="text-gray-400">From published pages in this language. Save the page first if you've just added links.</p>
    </div>
  </div>
</template>

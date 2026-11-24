<script setup lang="ts">
// Pages on this site about the same thing as this one (GET /api/v1/content/:id/related,
// smart search's Vectorize index): ideas for internal links, and a warning sign for two
// pages covering the same ground. Only asked for on a button press, because each lookup
// uses a little of the site's AI allowance.
const props = defineProps<{ contentId: string }>()

interface RelatedItem { id: string; title: string; slug: string; score: number }

const results = ref<RelatedItem[] | null>(null)
const unavailable = ref(false)
const { run, isRunning } = useAdminAction()

async function find() {
  const url: string = `/api/v1/content/${props.contentId}/related`
  const res = await run(() => $fetch<{ available: boolean; results: RelatedItem[] }>(url), { errorTitle: "Couldn't find related pages", key: 'related' })
  if (!res) return
  unavailable.value = !res.available
  results.value = res.results
}

watch(() => props.contentId, () => {
  results.value = null
  unavailable.value = false
})
</script>

<template>
  <div class="space-y-2">
    <div class="flex items-center justify-between gap-2">
      <p class="text-xs font-semibold text-gray-400 uppercase tracking-wide">Related pages</p>
      <UButton size="xs" variant="ghost" icon="i-lucide-search" :loading="isRunning('related')" @click="find">
        {{ results ? 'Look again' : 'Find' }}
      </UButton>
    </div>
    <p v-if="!results" class="text-xs text-gray-500">
      Pages on your site about the same thing, to link to (or to check you're not writing the same page twice). Needs smart search.
    </p>
    <p v-else-if="unavailable" class="text-xs text-gray-500">
      Related pages can't be found right now: smart search isn't set up on this site (it needs the Vectorize index from the installation guide), or this month's AI allowance is used up.
    </p>
    <p v-else-if="!results.length" class="text-xs text-gray-500">
      Nothing close yet. Only published, public pages are compared, and this page needs a title and a summary.
    </p>
    <ul v-else class="space-y-1">
      <li v-for="r in results" :key="r.id">
        <NuxtLink :to="`/admin/content/${r.id}`" class="block text-sm text-primary-600 dark:text-primary-400 hover:underline truncate">
          {{ r.title }}
        </NuxtLink>
        <p class="text-xs text-gray-400 font-mono truncate">/{{ r.slug }}</p>
      </li>
    </ul>
  </div>
</template>

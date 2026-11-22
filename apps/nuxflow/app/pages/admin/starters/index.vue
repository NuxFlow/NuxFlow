<script setup lang="ts">
import type { StartersResponse, StarterInstallView, StarterSummary } from '#shared/lib/starters'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Starter sites' })

const { data, error, refresh } = await useFetch<StartersResponse>('/api/v1/starters')

const chosen = ref<StarterSummary | null>(null)
const resume = ref<StarterInstallView | null>(null)
const modalOpen = ref(false)

// Filtering: one category dropdown (with counts) plus a search box. A row of buttons, one
// per category, became a wall once the catalog grew.
const ALL = 'all'
const category = ref(ALL)
const search = ref('')
const categoryItems = computed(() => {
  const all = data.value?.starters ?? []
  const counts = new Map<string, number>()
  for (const s of all) counts.set(s.category, (counts.get(s.category) ?? 0) + 1)
  return [
    { label: `All categories (${all.length})`, value: ALL },
    ...[...counts].sort(([a], [b]) => a.localeCompare(b)).map(([c, n]) => ({ label: `${c} (${n})`, value: c })),
  ]
})
const shown = computed(() => {
  const words = search.value.toLowerCase().split(/\s+/).filter(Boolean)
  return (data.value?.starters ?? []).filter((s) => {
    if (category.value !== ALL && s.category !== category.value) return false
    const text = `${s.name} ${s.description} ${s.category}`.toLowerCase()
    return words.every(w => text.includes(w))
  })
})
const filtered = computed(() => category.value !== ALL || search.value.trim() !== '')
function clearFilters() {
  category.value = ALL
  search.value = ''
}
const needsStorageCount = computed(() => (data.value?.starters ?? []).filter(s => s.needsStorage).length)

function choose(id: string) {
  chosen.value = data.value?.starters.find(s => s.id === id) ?? null
  resume.value = null
  modalOpen.value = true
}

function continueInstall() {
  chosen.value = null
  resume.value = data.value?.install ?? null
  modalOpen.value = true
}
</script>

<template>
  <div class="space-y-6">
    <div>
      <h1 class="text-xl font-bold text-gray-900 dark:text-white">Starter sites</h1>
      <p class="mt-1 text-sm text-gray-500 dark:text-gray-400">
        Ready-made sites to start from. Switching keeps your current pages and posts as drafts, so nothing is lost.
      </p>
    </div>

    <UAlert v-if="error" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(error, 'Could not load the starter sites')" />

    <UAlert
      v-if="data?.install"
      color="info"
      variant="soft"
      icon="i-lucide-loader"
      :title="`${data.install.starterName} isn't finished installing`"
      :description="data.install.error ?? (data.install.imagesTotal ? `${data.install.imagesDone} of ${data.install.imagesTotal} images copied so far.` : 'Continue to add its pages.')"
      :actions="[{ label: 'Continue', onClick: continueInstall }]"
    />

    <p v-if="data?.applied" class="text-sm text-gray-500 dark:text-gray-400">
      Last installed: <strong class="text-gray-700 dark:text-gray-200">{{ data.applied.name }}</strong>, {{ formatLocalDate(data.applied.at) }}.
    </p>

    <UAlert
      v-if="data && !data.storageReady && needsStorageCount"
      color="warning"
      variant="soft"
      icon="i-lucide-hard-drive"
      title="Some starter sites need file storage"
      description="Starters with images copy them into your media library, which needs R2 or Cloudflare Images. Connect one in Settings → Media to use them."
      :actions="[{ label: 'Open Settings → Media', to: '/admin/settings?tab=Media' }]"
    />

    <UCard v-if="data?.setupNeeds?.length && !data.install">
      <AdminStartersSetupNeeds :needs="data.setupNeeds" />
    </UCard>

    <p v-if="data?.catalogError" class="text-sm text-gray-500 dark:text-gray-400">
      {{ data.catalogError }} The built-in starter sites are still available.
    </p>

    <div v-if="(data?.starters.length ?? 0) > 1" class="flex flex-col gap-3 sm:flex-row sm:items-center">
      <UInput
        v-model="search"
        icon="i-lucide-search"
        placeholder="Search starter sites"
        aria-label="Search starter sites"
        class="w-full sm:max-w-xs"
      />
      <USelect
        v-model="category"
        :items="categoryItems"
        aria-label="Category"
        class="w-full sm:w-64"
      />
      <p v-if="filtered" class="text-sm text-gray-500 dark:text-gray-400">
        {{ shown.length }} of {{ data?.starters.length }}
        <UButton variant="link" size="sm" class="px-1" @click="clearFilters">Clear</UButton>
      </p>
    </div>

    <div v-if="data && filtered && shown.length === 0" class="rounded-lg border border-dashed border-gray-300 p-8 text-center text-sm text-gray-500 dark:border-gray-700 dark:text-gray-400">
      No starter sites match.
      <UButton variant="link" size="sm" class="px-1" @click="clearFilters">Show them all</UButton>
    </div>

    <StarterPicker
      v-if="data"
      :starters="shown"
      :storage-ready="data.storageReady"
      :current-id="data.applied?.id ?? null"
      action-label="Use this starter"
      :disabled="!!data.install"
      @select="choose"
    />

    <AdminStartersInstallModal v-model:open="modalOpen" :starter="chosen" :resume="resume" @changed="refresh()" />
  </div>
</template>

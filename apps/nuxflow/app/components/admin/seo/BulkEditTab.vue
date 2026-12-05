<script setup lang="ts">
// SEO → Bulk edit (SEO audit C10): every published page of a type in one table, with its
// search title, description and robots value editable in place. Each changed row is saved
// with the normal content PATCH and its version, so a page someone else changed meanwhile
// is left alone and says so.
import type { ContentTypesResponse } from '#shared/lib/content-type-types'
import type { ContentListItem, ContentListResponse } from '#shared/lib/content-list-types'

const { run, isRunning } = useAdminAction()

const TITLE_MAX = 60
const DESCRIPTION_MAX = 160
const ROBOTS_DEFAULT = '__default__'
const robotsItems = [
  { value: ROBOTS_DEFAULT, label: 'Default' },
  { value: 'index,follow', label: 'Index' },
  { value: 'noindex,follow', label: 'No index' },
  { value: 'noindex,nofollow', label: 'No index, no follow' },
  { value: 'index,nofollow', label: 'Index, no follow' },
]

interface Row {
  id: string
  title: string
  path: string
  version: number
  seoTitle: string
  seoDescription: string
  robots: string
  saved: { seoTitle: string; seoDescription: string; robots: string }
  outcome?: 'saved' | 'failed'
  message?: string
}

const { data: typesData } = await useFetch<ContentTypesResponse>('/api/v1/content-types', { default: () => ({ types: [] }) })
const typeItems = computed(() => (typesData.value?.types ?? []).map(t => ({ label: t.name, value: t.slug })))
const type = ref('page')
const search = ref('')
const query = ref('')
let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(search, (v) => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { query.value = v.trim() }, 300)
})

const rows = ref<Row[]>([])
const page = ref(1)
const total = ref(0)
const loading = ref(false)
const loadError = ref<string | null>(null)

const isDirty = (r: Row) => r.seoTitle !== r.saved.seoTitle || r.seoDescription !== r.saved.seoDescription || r.robots !== r.saved.robots

function toRow(i: ContentListItem): Row {
  const saved = { seoTitle: i.seoTitle ?? '', seoDescription: i.seoDescription ?? '', robots: i.metaRobots || ROBOTS_DEFAULT }
  return { id: i.id, title: i.title, path: i.path ?? `/${i.slug}`, version: i.version, ...saved, saved }
}

// Only the newest request's answer is used (typing in the search box sends several).
let latest = 0
async function load(reset: boolean) {
  if (reset) page.value = 1
  const ticket = ++latest
  loading.value = true
  loadError.value = null
  try {
    const res = await $fetch<ContentListResponse>('/api/v1/content', {
      query: { type: type.value, status: 'published', seo: '1', q: query.value || undefined, sort: 'title', page: page.value, limit: 50 },
    })
    if (ticket !== latest) return
    // A row being edited keeps what was typed, whatever the list does around it.
    const editing = new Map(rows.value.filter(isDirty).map(r => [r.id, r]))
    const next = res.items.map(i => editing.get(i.id) ?? toRow(i))
    rows.value = reset ? next : [...rows.value, ...next]
    total.value = res.total ?? rows.value.length
  }
  catch (e) {
    if (ticket === latest) loadError.value = getErrorMessage(e, 'Could not load the pages')
  }
  finally {
    if (ticket === latest) loading.value = false
  }
}
// In the browser only: the list is for editing, not for the server-rendered page.
onMounted(() => load(true))
watch([type, query], () => load(true))

const dirty = computed(() => rows.value.filter(isDirty))

async function saveAll() {
  const toSave = dirty.value
  await run(async () => {
    let saved = 0
    for (const r of toSave) {
      const url: string = `/api/v1/content/${r.id}`
      try {
        const res = await $fetch<{ version?: number }>(url, {
          method: 'PATCH',
          body: {
            seoTitle: r.seoTitle.trim(),
            seoDescription: r.seoDescription.trim(),
            metaRobots: r.robots === ROBOTS_DEFAULT ? null : r.robots,
            expectedVersion: r.version,
          },
        })
        if (typeof res?.version === 'number') r.version = res.version
        r.seoTitle = r.seoTitle.trim()
        r.seoDescription = r.seoDescription.trim()
        r.saved = { seoTitle: r.seoTitle, seoDescription: r.seoDescription, robots: r.robots }
        r.outcome = 'saved'
        r.message = undefined
        saved++
      }
      catch (e) {
        r.outcome = 'failed'
        r.message = (e as { statusCode?: number })?.statusCode === 409
          ? 'Someone changed this page meanwhile, so it was left alone. Reload the list and try again.'
          : getErrorMessage(e, 'Could not save')
      }
    }
    return { saved, failed: toSave.length - saved }
  }, {
    successTitle: r => (r.saved ? `Saved ${r.saved} page${r.saved === 1 ? '' : 's'}${r.failed ? ` (${r.failed} not saved, see below)` : ''}` : undefined),
    errorTitle: "Couldn't save the changes",
    key: 'save',
  })
}

function revert(r: Row) {
  Object.assign(r, r.saved)
  r.outcome = undefined
  r.message = undefined
}

const lengthClass = (n: number, max: number) => (n > max ? 'text-warning-600' : 'text-gray-400')
</script>

<template>
  <div class="space-y-4" data-testid="seo-bulk-edit">
    <p class="text-sm text-gray-500">
      The search title and description of every published page, in one place. Leave a title empty to use the page's own title, and a description empty to use its excerpt. Changes go live when you save.
    </p>

    <div class="flex flex-wrap items-center gap-3">
      <USelect v-model="type" :items="typeItems" class="w-48" aria-label="Content type" />
      <UInput v-model="search" icon="i-lucide-search" placeholder="Find by title or address" class="w-64" aria-label="Find a page" />
      <div class="ml-auto flex items-center gap-2">
        <span v-if="dirty.length" class="text-sm text-gray-500">{{ dirty.length }} unsaved change{{ dirty.length === 1 ? '' : 's' }}</span>
        <UButton icon="i-lucide-save" :disabled="!dirty.length" :loading="isRunning('save')" @click="saveAll">Save changes</UButton>
      </div>
    </div>

    <UAlert v-if="loadError" color="error" variant="soft" icon="i-lucide-circle-alert" :description="loadError" />

    <UCard :ui="{ body: 'p-0 sm:p-0' }">
      <p v-if="!loading && !rows.length" class="text-sm text-gray-500 text-center py-8">No published pages of this type{{ query ? ' match' : '' }}.</p>
      <div v-else class="divide-y divide-default">
        <div
          v-for="r in rows"
          :key="r.id"
          class="grid gap-3 p-4 lg:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_minmax(0,1.4fr)_9rem]"
          :class="isDirty(r) ? 'bg-primary-50/50 dark:bg-primary-950/20' : ''"
          :data-testid="`bulk-row-${r.id}`"
        >
          <div class="min-w-0">
            <NuxtLink :to="`/admin/content/${r.id}`" class="block truncate text-sm font-medium text-highlighted hover:text-primary-500">{{ r.title }}</NuxtLink>
            <p class="truncate text-xs text-gray-400">{{ r.path }}</p>
            <p v-if="r.outcome === 'saved' && !isDirty(r)" class="mt-1 text-xs text-success-600">Saved</p>
            <p v-else-if="r.outcome === 'failed'" class="mt-1 text-xs text-error-600">{{ r.message }}</p>
            <UButton v-if="isDirty(r)" size="xs" variant="link" color="neutral" class="px-0" @click="revert(r)">Undo changes</UButton>
          </div>
          <UFormField :hint="`${r.seoTitle.length}/${TITLE_MAX}`" :ui="{ hint: lengthClass(r.seoTitle.length, TITLE_MAX) }" label="Search title">
            <UInput v-model="r.seoTitle" :placeholder="r.title" maxlength="200" class="w-full" size="sm" />
          </UFormField>
          <UFormField :hint="`${r.seoDescription.length}/${DESCRIPTION_MAX}`" :ui="{ hint: lengthClass(r.seoDescription.length, DESCRIPTION_MAX) }" label="Description">
            <UTextarea v-model="r.seoDescription" :rows="2" autoresize maxlength="500" placeholder="The page's excerpt is used" class="w-full" size="sm" />
          </UFormField>
          <UFormField label="Search engines">
            <USelect v-model="r.robots" :items="robotsItems" size="sm" class="w-full" />
          </UFormField>
        </div>
      </div>
    </UCard>

    <div v-if="rows.length < total" class="flex justify-center">
      <UButton variant="outline" color="neutral" size="sm" :loading="loading" @click="page++; load(false)">Load more</UButton>
    </div>
  </div>
</template>

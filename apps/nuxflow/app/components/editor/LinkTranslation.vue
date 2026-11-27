<script setup lang="ts">
import { SITE_LANGUAGES } from '#shared/lib/site-locale'
import type { ContentListItem, ContentListResponse } from '#shared/lib/content-list-types'

// Links a page that already exists as a translation of this one (for a site that wrote its
// Spanish pages before translations existed, or translated outside NuxFlow). Sets the
// other page's language and original; the server checks it's the same kind of item, an
// original itself with no translations of its own, and a different language.

const props = defineProps<{ itemId: string; typeSlug: string; sourceLocale: string | null }>()
const emit = defineEmits<{ linked: [] }>()
const { run, isRunning } = useAdminAction()

const open = ref(false)
const search = ref('')
const results = ref<ContentListItem[]>([])
const picked = ref<ContentListItem | null>(null)
const locale = ref('')
const localeItems = computed(() => SITE_LANGUAGES.filter(l => l.value !== props.sourceLocale).map(l => ({ label: `${l.label} (${l.value})`, value: l.value })))

let timer: ReturnType<typeof setTimeout> | undefined
watch(search, (v) => {
  clearTimeout(timer)
  timer = setTimeout(async () => {
    if (!v.trim()) {
      results.value = []
      return
    }
    // Not useAdminAction(): a quiet lookup while typing.
    try {
      const res = await $fetch<ContentListResponse>('/api/v1/content', { query: { type: props.typeSlug, q: v.trim(), limit: '10' } })
      results.value = res.items.filter(i => i.id !== props.itemId && !i.sourceItemId)
    }
    catch {
      results.value = []
    }
  }, 300)
})

function pick(item: ContentListItem) {
  picked.value = item
  if (item.locale && item.locale !== props.sourceLocale) locale.value = item.locale
}

async function link() {
  if (!picked.value || !locale.value) return
  const url: string = `/api/v1/content/${picked.value.id}`
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'PATCH', body: { sourceItemId: props.itemId, locale: locale.value } })
    open.value = false
    picked.value = null
    search.value = ''
    emit('linked')
  }, { key: 'link', successTitle: 'Linked as a translation', errorTitle: "Couldn't link it" })
}
</script>

<template>
  <div class="mt-3">
    <button v-if="!open" type="button" class="text-xs text-primary-500 hover:underline" @click="open = true">
      Link an existing page as a translation…
    </button>
    <div v-else class="space-y-2">
      <UInput v-model="search" size="sm" icon="i-lucide-search" placeholder="Find the page…" class="w-full" aria-label="Find the page to link" />
      <ul v-if="results.length && !picked" class="max-h-40 overflow-y-auto rounded border border-gray-100 dark:border-gray-800 text-sm">
        <li v-for="r in results" :key="r.id">
          <button type="button" class="w-full text-left px-2 py-1 hover:bg-gray-50 dark:hover:bg-gray-800 truncate" @click="pick(r)">
            {{ r.title }} <span class="text-xs text-gray-400">/{{ r.slug }}</span>
          </button>
        </li>
      </ul>
      <template v-if="picked">
        <p class="text-xs text-gray-600 dark:text-gray-300">
          <strong>{{ picked.title }}</strong> becomes the translation in:
        </p>
        <USelect v-model="locale" :items="localeItems" size="sm" placeholder="Language…" class="w-full" aria-label="Its language" />
      </template>
      <div class="flex gap-2">
        <UButton size="xs" :disabled="!picked || !locale" :loading="isRunning('link')" @click="link">Link</UButton>
        <UButton size="xs" variant="ghost" color="neutral" @click="open = false; picked = null; search = ''">Cancel</UButton>
      </div>
    </div>
  </div>
</template>

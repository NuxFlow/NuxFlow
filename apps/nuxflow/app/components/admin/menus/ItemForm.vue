<script setup lang="ts">
// One menu link's details, for adding a new item and editing an existing one (Admin →
// Navigation → a menu). A link goes to:
// - content: any page, post, event, product or custom type item, stored as `type: 'page'`
//   with its id, so it follows the item when its address changes (server/utils/menus.ts);
// - a category or tag archive (`/{taxonomy}/{term}`), stored as a site path — renaming a
//   term writes a 301 from the old address, so the link keeps working;
// - any address: a site path, #anchor, https://, mailto: or tel:;
// - nothing (a heading): a top-level label that only opens the drop-down of links under it.
// A top-level link can also be shown as a button in the header ("Book now").
import { MENU_ICONS, type MenuAudience, type MenuIcon, type MenuLink, type MenuLinkRel } from '#shared/lib/menu-types'
import type { ContentListResponse } from '#shared/lib/content-list-types'
import type { ContentTypesResponse } from '#shared/lib/content-type-types'

// canNest defaults to true: Vue reads a missing boolean prop as false, which greyed out
// "Where" in the Add item form (it never passes the prop).
const props = withDefaults(defineProps<{
  /** The link being edited; absent when adding one. */
  initial?: MenuLink | null
  /** The item it sits under (null = top level). */
  initialParentId?: string | null
  /** Top-level items it can be put under (an item never under itself). */
  parents: { id: string; label: string }[]
  /** An item with a dropdown of its own can't move under another one (one level only). */
  canNest?: boolean
  submitLabel: string
}>(), { initial: null, initialParentId: null, canNest: true })

const emit = defineEmits<{
  submit: [link: MenuLink, parentId: string | null]
  cancel: []
}>()

type Kind = 'content' | 'term' | 'url' | 'heading'
const TOP = '__top__'

const kind = ref<Kind>('content')
const label = ref('')
const target = ref<'_self' | '_blank'>('_self')
const parentId = ref<string>(TOP)
const asButton = ref(false)
// Optional: an icon before the label, and (outside addresses) nofollow/sponsored.
const icon = ref<MenuIcon | ''>('')
const rel = ref<MenuLinkRel | ''>('')
// Who sees it: everyone, or only signed-in / signed-out / member visitors.
const show = ref<MenuAudience | 'all'>('all')
const url = ref('')
// The chosen content item, or category/tag archive.
const content = ref<{ id: string; title: string; slug: string } | null>(null)
const termPath = ref('')
const termName = ref('')

function reset() {
  const link = props.initial
  label.value = link?.label ?? ''
  target.value = link?.target ?? '_self'
  parentId.value = props.initialParentId ?? TOP
  content.value = link?.type === 'page' && link.contentId ? { id: link.contentId, title: link.label, slug: link.slug ?? '' } : null
  url.value = link?.type === 'url' ? link.url ?? '' : ''
  termPath.value = ''
  termName.value = ''
  kind.value = link?.type === 'heading' ? 'heading' : link?.type === 'url' ? 'url' : 'content'
  asButton.value = link?.style === 'button'
  icon.value = link?.icon ?? ''
  rel.value = link?.type === 'url' ? link.rel ?? '' : ''
  show.value = link?.show ?? 'all'
}
// A heading lives at the top level (its links go under it).
watch(kind, (k) => { if (k === 'heading') parentId.value = TOP })
// "Show as a button": a top-level link with no drop-down of its own.
const canBeButton = computed(() => kind.value !== 'heading' && parentId.value === TOP && props.canNest)
watch(() => [props.initial, props.initialParentId], reset, { immediate: true })

// ── Content: a type, then search its items ───────────────────────────────────
const { data: typesData } = await useFetch<ContentTypesResponse>('/api/v1/content-types', { server: false })
const typeOptions = computed(() => (typesData.value?.types ?? []).map(t => ({ label: t.name, value: t.slug })))
const typeSlug = ref('page')
const search = ref('')
const debounced = ref('')
let timer: ReturnType<typeof setTimeout> | undefined
watch(search, (v) => {
  clearTimeout(timer)
  timer = setTimeout(() => { debounced.value = v.trim() }, 250)
})
const { data: found, pending: searching } = await useFetch<ContentListResponse>('/api/v1/content', {
  query: computed(() => ({ type: typeSlug.value, q: debounced.value || undefined, limit: 30, sort: debounced.value ? 'title' : 'updated' })),
  server: false,
  watch: [typeSlug, debounced],
})
// Originals only: a menu links the original and shows each language its own translation.
const results = computed(() => (found.value?.items ?? []).filter(i => !i.sourceItemId && i.status !== 'archived'))

function pickContent(item: { id: string; title: string; slug: string }) {
  content.value = { id: item.id, title: item.title, slug: item.slug }
}

// ── Categories and tags ──────────────────────────────────────────────────────
interface TaxonomyRow { id: string; slug: string; name: string }
interface TermRow { id: string; slug: string; name: string }
const { data: taxData } = await useFetch<{ taxonomies: TaxonomyRow[] }>('/api/v1/taxonomies', { server: false })
const taxonomyId = ref('')
watch(taxData, (d) => { if (!taxonomyId.value && d?.taxonomies[0]) taxonomyId.value = d.taxonomies[0].id }, { immediate: true })
const taxonomy = computed(() => taxData.value?.taxonomies.find(t => t.id === taxonomyId.value) ?? null)
const termsUrl = computed<string>(() => `/api/v1/taxonomies/${taxonomyId.value}/terms`)
// Fetched once a taxonomy is chosen (the URL follows it).
const { data: termsData, execute: loadTerms } = await useFetch<{ terms: TermRow[] }>(termsUrl, { server: false, immediate: false, watch: false })
watch(taxonomyId, (id) => { if (id) void loadTerms() }, { immediate: true })
const termChoices = computed(() => {
  const t = taxonomy.value
  if (!t) return []
  return [
    { path: `/${t.slug}`, name: `All ${inSentence(t.name)}` },
    ...(termsData.value?.terms ?? []).map(term => ({ path: `/${t.slug}/${term.slug}`, name: term.name })),
  ]
})

// ── Common links ─────────────────────────────────────────────────────────────
const COMMON = [
  { label: 'Home', url: '/' },
  { label: 'Blog', url: '/blog' },
  { label: 'Search', url: '/search' },
]

function pickCommon(c: { label: string; url: string }) {
  url.value = c.url
  if (!label.value) label.value = c.label
}

// ── Icon and search-engine hint ──────────────────────────────────────────────
const NO_ICON = '__none__'
const iconOptions = [
  { label: 'No icon', value: NO_ICON },
  ...MENU_ICONS.map(name => ({ label: name.replace(/-\d+$/, '').replace(/-/g, ' '), value: name, icon: `i-lucide-${name}` })),
]
const iconModel = computed({
  get: () => icon.value || NO_ICON,
  set: (v: string) => { icon.value = v === NO_ICON ? '' : v as MenuIcon },
})
// nofollow/sponsored are for links to other websites.
const isOutsideAddress = computed(() => kind.value === 'url' && /^https?:\/\//i.test(url.value.trim()))
const REL_NONE = '__none__'
const relOptions = [
  { label: 'Normal link', value: REL_NONE },
  { label: "Don't vouch for it (nofollow)", value: 'nofollow' },
  { label: 'Paid or sponsored (sponsored)', value: 'sponsored' },
]
const relModel = computed({
  get: () => rel.value || REL_NONE,
  set: (v: string) => { rel.value = v === REL_NONE ? '' : v as MenuLinkRel },
})

const showOptions = [
  { label: 'Everyone', value: 'all' },
  { label: 'Signed-in visitors', value: 'signed-in' },
  { label: 'Signed-out visitors', value: 'signed-out' },
  { label: 'Members (active membership)', value: 'members' },
]

const URL_RE = /^(?:\/(?!\/)|#|https?:\/\/|mailto:|tel:)/i
const urlProblem = computed(() => kind.value === 'url' && url.value.trim() && !URL_RE.test(url.value.trim()) && url.value.trim() !== '/'
  ? 'Use a site path like /about, a #section, a full https:// address, mailto: or tel:'
  : '')

const ready = computed(() => {
  if (kind.value === 'heading') return Boolean(label.value.trim())
  if (kind.value === 'content') return Boolean(content.value)
  if (kind.value === 'term') return Boolean(termPath.value)
  return Boolean(url.value.trim()) && !urlProblem.value
})

function submit() {
  if (!ready.value) return
  const id = props.initial?.id ?? Date.now().toString(36) + Math.random().toString(36).slice(2, 6)
  let link: MenuLink
  if (kind.value === 'heading') {
    link = { id, type: 'heading', label: label.value.trim(), target: '_self' }
  } else if (kind.value === 'content') {
    link = { id, type: 'page', contentId: content.value!.id, slug: content.value!.slug, label: label.value.trim() || content.value!.title, target: target.value }
  } else if (kind.value === 'term') {
    link = { id, type: 'url', url: termPath.value, label: label.value.trim() || termName.value, target: target.value }
  } else {
    link = { id, type: 'url', url: url.value.trim(), label: label.value.trim() || url.value.trim(), target: target.value }
  }
  if (canBeButton.value && asButton.value) link.style = 'button'
  if (icon.value) link.icon = icon.value
  if (isOutsideAddress.value && rel.value) link.rel = rel.value
  if (show.value !== 'all') link.show = show.value
  emit('submit', link, parentId.value === TOP ? null : parentId.value)
  // Ready for the next one, on the same tab (adding several addresses in a row is common).
  if (!props.initial) {
    label.value = ''
    url.value = ''
    content.value = null
    termPath.value = ''
    termName.value = ''
    asButton.value = false
    icon.value = ''
    rel.value = ''
    show.value = 'all'
    // Back to the top level: the next item silently went under the same parent (QA GAP-013).
    parentId.value = props.initialParentId ?? TOP
  }
}

const parentOptions = computed(() => [
  { label: 'Top level', value: TOP },
  ...props.parents.map(p => ({ label: `Under “${p.label}”`, value: p.id })),
])
</script>

<template>
  <div class="space-y-3">
    <div class="flex flex-wrap rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden w-fit text-xs" role="tablist" aria-label="What it links to">
      <button
        v-for="k in ([['content', 'Page or post'], ['term', 'Category or tag'], ['url', 'Address'], ['heading', 'Heading only']] as const)"
        :key="k[0]"
        type="button"
        role="tab"
        :aria-selected="kind === k[0]"
        class="px-3 py-1.5 transition-colors"
        :class="kind === k[0] ? 'bg-primary-600 text-white' : 'text-gray-500 hover:bg-gray-50 dark:hover:bg-gray-800'"
        @click="kind = k[0]"
      >
        {{ k[1] }}
      </button>
    </div>

    <!-- Any content item -->
    <div v-if="kind === 'content'" class="space-y-2">
      <div class="grid gap-2 sm:grid-cols-[10rem_1fr]">
        <USelect v-model="typeSlug" :items="typeOptions" aria-label="Content type" />
        <UInput v-model="search" icon="i-lucide-search" placeholder="Search by title" aria-label="Search" />
      </div>
      <p v-if="content" class="text-xs text-gray-600 dark:text-gray-300">
        Links to <strong>{{ content.title }}</strong> <span class="font-mono text-gray-400">/{{ content.slug }}</span>
      </p>
      <ul class="max-h-48 overflow-y-auto rounded-lg border border-gray-200 dark:border-gray-800 divide-y divide-gray-100 dark:divide-gray-800">
        <li v-if="searching && !results.length" class="px-3 py-2 text-xs text-gray-400">Searching…</li>
        <li v-else-if="!results.length" class="px-3 py-2 text-xs text-gray-400">Nothing found.</li>
        <li v-for="r in results" :key="r.id">
          <button
            type="button"
            class="w-full text-left px-3 py-1.5 text-sm hover:bg-gray-50 dark:hover:bg-gray-800 flex items-center justify-between gap-2"
            :class="content?.id === r.id ? 'bg-primary-50 dark:bg-primary-950' : ''"
            @click="pickContent(r)"
          >
            <span class="truncate">{{ r.title }}</span>
            <span v-if="r.status !== 'published'" class="text-xs text-gray-400 shrink-0">{{ r.status }}</span>
          </button>
        </li>
      </ul>
      <p class="text-xs text-gray-400">A link to something that isn't published yet appears on the site once it is.</p>
    </div>

    <!-- A category or tag archive -->
    <div v-else-if="kind === 'term'" class="space-y-2">
      <USelect
        v-model="taxonomyId"
        :items="(taxData?.taxonomies ?? []).map(t => ({ label: t.name, value: t.id }))"
        aria-label="Taxonomy"
        class="w-full sm:w-60"
      />
      <ul class="max-h-48 overflow-y-auto rounded-lg border border-gray-200 dark:border-gray-800 divide-y divide-gray-100 dark:divide-gray-800">
        <li v-if="!termChoices.length" class="px-3 py-2 text-xs text-gray-400">No categories or tags yet.</li>
        <li v-for="c in termChoices" :key="c.path">
          <button
            type="button"
            class="w-full text-left px-3 py-1.5 text-sm hover:bg-gray-50 dark:hover:bg-gray-800 flex items-center justify-between gap-2"
            :class="termPath === c.path ? 'bg-primary-50 dark:bg-primary-950' : ''"
            @click="termPath = c.path; termName = c.name"
          >
            <span class="truncate">{{ c.name }}</span>
            <span class="text-xs text-gray-400 font-mono shrink-0">{{ c.path }}</span>
          </button>
        </li>
      </ul>
    </div>

    <!-- No address: a heading for a drop-down -->
    <p v-else-if="kind === 'heading'" class="text-xs text-gray-500 dark:text-gray-400">
      A label like “Services” that opens a drop-down instead of going to a page. Put links under it with <strong>Where</strong>; it isn't shown until it has some.
    </p>

    <!-- Any address -->
    <div v-else class="space-y-2">
      <UFormField label="Address" :error="urlProblem || undefined">
        <UInput v-model="url" placeholder="/about, #contact, mailto:… or a full web address" class="w-full" />
      </UFormField>
      <div class="flex flex-wrap gap-1">
        <UButton v-for="c in COMMON" :key="c.url" size="xs" variant="soft" color="neutral" @click="pickCommon(c)">
          {{ c.label }}
        </UButton>
      </div>
    </div>

    <div class="grid gap-3 sm:grid-cols-3">
      <UFormField label="Label" :hint="kind === 'heading' ? 'Needed' : 'Blank = its title'">
        <UInput v-model="label" :placeholder="kind === 'heading' ? 'e.g. Services' : 'Optional'" class="w-full" />
      </UFormField>
      <UFormField label="Where">
        <USelect v-model="parentId" :items="parentOptions" :disabled="!canNest || kind === 'heading'" class="w-full" />
      </UFormField>
      <UFormField v-if="kind !== 'heading'" label="Opens in">
        <USelect v-model="target" :items="[{ label: 'Same tab', value: '_self' }, { label: 'New tab', value: '_blank' }]" class="w-full" />
      </UFormField>
    </div>
    <div class="grid gap-3 sm:grid-cols-3">
      <UFormField label="Icon" hint="Optional">
        <USelectMenu v-model="iconModel" :items="iconOptions" value-key="value" :search-input="{ placeholder: 'Find an icon' }" class="w-full" aria-label="Icon">
          <template #leading>
            <UIcon v-if="icon" :name="`i-lucide-${icon}`" class="size-4" />
          </template>
        </USelectMenu>
      </UFormField>
      <UFormField label="Who sees it">
        <USelect v-model="show" :items="showOptions" class="w-full" aria-label="Who sees it" />
      </UFormField>
      <UFormField v-if="isOutsideAddress" label="For search engines">
        <USelect v-model="relModel" :items="relOptions" class="w-full" aria-label="For search engines" />
      </UFormField>
    </div>
    <p v-if="show !== 'all'" class="text-xs text-gray-500 dark:text-gray-400">
      Only the menu changes: the page itself stays open to anyone with its address. To keep a page for members, set that in the page's own settings.
    </p>
    <UCheckbox
      v-if="canBeButton"
      v-model="asButton"
      label="Show as a button"
      description="In the header, filled in your theme colour — for something like “Book now”."
    />
    <p v-if="!canNest" class="text-xs text-gray-400">This item has its own dropdown, so it stays at the top level.</p>

    <div class="flex gap-2">
      <UButton :icon="initial ? 'i-lucide-check' : 'i-lucide-plus'" :variant="initial ? 'solid' : 'outline'" :disabled="!ready" @click="submit">
        {{ submitLabel }}
      </UButton>
      <UButton v-if="initial" variant="ghost" color="neutral" @click="emit('cancel')">Cancel</UButton>
    </div>
  </div>
</template>

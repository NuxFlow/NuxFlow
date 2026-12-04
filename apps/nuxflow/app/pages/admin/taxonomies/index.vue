<script setup lang="ts">
import { slugify } from '#shared/lib/slug'
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Categories & tags' })

const route = useRoute()
const router = useRouter()
const { run, isRunning } = useAdminAction()

const access = await fetchAdminAccess()
const canDeleteTaxonomy = computed(() => Boolean(access?.role && roleAtLeast(access.role, 'admin')))

const { data, refresh } = await useFetch<{ taxonomies: AdminTaxonomy[] }>('/api/v1/taxonomies', {
  default: () => ({ taxonomies: [] }),
})

// ── Selected taxonomy (kept in ?t= so a reload or shared link reopens it) ─────
const activeId = computed(() => (route.query.t as string | undefined) ?? null)
const activeTaxonomy = computed(() => data.value.taxonomies.find(t => t.id === activeId.value) ?? null)

function selectTaxonomy(tax: AdminTaxonomy | null) {
  router.replace({ query: { ...route.query, t: tax?.id } })
}

const terms = ref<AdminTerm[]>([])
const loadingTerms = computed(() => isRunning('loadTerms'))

async function loadTerms() {
  const tax = activeTaxonomy.value
  if (!tax) {
    terms.value = []
    return
  }
  const url: string = `/api/v1/taxonomies/${tax.id}/terms`
  const res = await run(() => $fetch<{ terms: AdminTerm[] }>(url), { errorTitle: "Couldn't load terms", key: 'loadTerms' })
  // Ignore a response for a taxonomy the user has since navigated away from.
  if (res && activeTaxonomy.value?.id === tax.id) terms.value = res.terms
}
watch(() => activeTaxonomy.value?.id, loadTerms, { immediate: true })

async function refreshAll() {
  await refresh()
  await loadTerms()
}

// ── Term list: tree order + search ────────────────────────────────────────────
const search = ref('')
watch(activeId, () => { search.value = '' })

// A tag list can run to thousands; drawing every row at once froze the page for seconds
// (90 s on a phone at 3,000 tags). Show a page at a time — the filter reaches the rest.
const TERMS_PAGE = 200
const shownCount = ref(TERMS_PAGE)
watch([activeId, search], () => { shownCount.value = TERMS_PAGE })

const treeTerms = computed(() => flattenTermTree(terms.value))
const visibleTerms = computed(() => {
  const q = search.value.trim().toLowerCase()
  if (!q) return treeTerms.value
  // Searching shows matches flat — indentation without their parents would mislead.
  return treeTerms.value
    .filter(t => t.name.toLowerCase().includes(q) || t.slug.includes(q))
    .map(t => ({ ...t, depth: 0 }))
})
const shownTerms = computed(() => visibleTerms.value.slice(0, shownCount.value))
const hiddenTermCount = computed(() => Math.max(0, visibleTerms.value.length - shownCount.value))
const termNames = computed(() => new Map(terms.value.map(t => [t.id, t.name])))
const parentName = (t: AdminTerm) => (t.parentId ? termNames.value.get(t.parentId) : undefined)

// Admin content list filtered to a term — for the first content type the taxonomy
// applies to (the list is per type), or posts when it applies to everything.
function contentLinkFor(term: AdminTerm) {
  const type = activeTaxonomy.value?.contentTypes[0] ?? 'post'
  return { path: '/admin/content', query: { type, term: term.id, termName: term.name } }
}

// ── Taxonomy modals ───────────────────────────────────────────────────────────
const taxonomyModalOpen = ref(false)
const editingTaxonomy = ref<AdminTaxonomy | null>(null)
function openTaxonomyModal(tax: AdminTaxonomy | null) {
  editingTaxonomy.value = tax
  taxonomyModalOpen.value = true
}

const deleteTaxonomyTarget = ref<AdminTaxonomy | null>(null)
const deleteTaxonomyOpen = computed({
  get: () => deleteTaxonomyTarget.value !== null,
  set: (v) => { if (!v) deleteTaxonomyTarget.value = null },
})
const deletingTaxonomy = computed(() => isRunning('deleteTaxonomy'))

async function deleteTaxonomy() {
  const target = deleteTaxonomyTarget.value
  if (!target) return
  const url: string = `/api/v1/taxonomies/${target.id}`
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'DELETE' })
    if (activeId.value === target.id) selectTaxonomy(null)
    deleteTaxonomyTarget.value = null
    await refresh()
  }, { successTitle: `${target.name} deleted`, errorTitle: "Couldn't delete the taxonomy", key: 'deleteTaxonomy' })
}

// ── Term modals ───────────────────────────────────────────────────────────────
const termModalOpen = ref(false)
const editingTerm = ref<AdminTerm | null>(null)
const newTermParentId = ref<string | null>(null)
function openTermModal(term: AdminTerm | null, parentId: string | null = null) {
  editingTerm.value = term
  newTermParentId.value = parentId
  termModalOpen.value = true
}

// Quick add (name only) from the panel footer.
const quickName = ref('')
const quickAdding = computed(() => isRunning('quickAdd'))
async function quickAdd() {
  const tax = activeTaxonomy.value
  const name = quickName.value.trim()
  if (!tax || !name) return
  if (!slugify(name)) {
    // No Latin letters/digits to build a slug from — the full form lets them type one.
    openTermModal(null)
    return
  }
  const url: string = `/api/v1/taxonomies/${tax.id}/terms`
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'POST', body: { name } })
    quickName.value = ''
    await refreshAll()
  }, { errorTitle: "Couldn't add the term", key: 'quickAdd' })
}

const deleteTermTarget = ref<AdminTerm | null>(null)
const deleteTermOpen = computed({
  get: () => deleteTermTarget.value !== null,
  set: (v) => { if (!v) deleteTermTarget.value = null },
})
const deletingTerm = computed(() => isRunning('deleteTerm'))
const deleteTermChildren = computed(() => terms.value.filter(t => t.parentId === deleteTermTarget.value?.id).length)

async function deleteTerm() {
  const tax = activeTaxonomy.value
  const target = deleteTermTarget.value
  if (!tax || !target) return
  const url: string = `/api/v1/taxonomies/${tax.id}/terms/${target.id}`
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'DELETE' })
    deleteTermTarget.value = null
    await refreshAll()
  }, { successTitle: `${target.name} deleted`, errorTitle: "Couldn't delete the term", key: 'deleteTerm' })
}

// ── Manual ordering (among siblings) ──────────────────────────────────────────
const reordering = computed(() => isRunning('reorder'))
// Siblings in tree order, grouped once per load — looking them up per row (twice, for
// each arrow) scanned every term for every row.
const siblingGroups = computed(() => {
  const groups = new Map<string, AdminTerm[]>()
  for (const t of treeTerms.value) {
    const key = t.parentId ?? ''
    const group = groups.get(key)
    if (group) group.push(t)
    else groups.set(key, [t])
  }
  return groups
})
const siblingIndex = computed(() => {
  const index = new Map<string, number>()
  for (const group of siblingGroups.value.values()) group.forEach((t, i) => index.set(t.id, i))
  return index
})
function siblingsOf(term: AdminTerm) {
  return siblingGroups.value.get(term.parentId ?? '') ?? []
}

async function move(term: AdminTerm, direction: -1 | 1) {
  const tax = activeTaxonomy.value
  if (!tax) return
  const siblings = siblingsOf(term)
  const index = siblings.findIndex(s => s.id === term.id)
  const swapWith = index + direction
  if (index < 0 || swapWith < 0 || swapWith >= siblings.length) return
  const ordered = [...siblings]
  ;[ordered[index], ordered[swapWith]] = [ordered[swapWith]!, ordered[index]!]
  const url: string = `/api/v1/taxonomies/${tax.id}/terms`
  await run(async () => {
    // Saves the whole sibling group's order in one request — equal sortOrders (e.g. all 0
    // from an import) otherwise can't be swapped, and one request per term meant thousands.
    await $fetch<{ updated: number }>(url, {
      method: 'POST',
      body: { action: 'reorder', parentId: term.parentId ?? null, termIds: ordered.map(t => t.id) },
    })
    await loadTerms()
  }, { errorTitle: "Couldn't reorder", key: 'reorder' })
}

function canMove(term: AdminTerm, direction: -1 | 1) {
  const index = siblingIndex.value.get(term.id)
  if (index === undefined) return false
  return index + direction >= 0 && index + direction < siblingsOf(term).length
}

// The less used row actions share one menu, so a long list draws fewer buttons.
function moreTermActions(term: AdminTerm) {
  const tax = activeTaxonomy.value
  const actions = []
  if (tax?.isHierarchical) actions.push({ label: 'Add a sub-term', icon: 'i-lucide-list-plus', onSelect: () => openTermModal(null, term.id) })
  if (terms.value.length >= 2) actions.push({ label: 'Merge into another term', icon: 'i-lucide-git-merge', onSelect: () => openMerge(term) })
  if (tax) actions.push({ label: 'View archive', icon: 'i-lucide-external-link', to: `/${tax.slug}/${term.slug}`, target: '_blank' })
  return [actions]
}

// ── Bulk delete & merge terms ─────────────────────────────────────────────────
const selectedTermIds = ref(new Set<string>())
watch(activeId, () => { selectedTermIds.value = new Set() })
const allTermsSelected = computed(() => visibleTerms.value.length > 0 && visibleTerms.value.every(t => selectedTermIds.value.has(t.id)))

function toggleTerm(id: string, on: boolean) {
  const next = new Set(selectedTermIds.value)
  if (on) next.add(id)
  else next.delete(id)
  selectedTermIds.value = next
}

function toggleAllTerms(on: boolean) {
  selectedTermIds.value = on ? new Set(visibleTerms.value.map(t => t.id)) : new Set()
}

const bulkDeleteOpen = ref(false)
const bulkDeleting = computed(() => isRunning('bulkDeleteTerms'))

async function bulkDeleteTerms() {
  const tax = activeTaxonomy.value
  const ids = [...selectedTermIds.value]
  if (!tax || !ids.length) return
  const url: string = `/api/v1/taxonomies/${tax.id}/terms/bulk-delete`
  await run(async () => {
    const res = await $fetch<{ deleted: number }>(url, { method: 'POST', body: { termIds: ids } })
    selectedTermIds.value = new Set()
    bulkDeleteOpen.value = false
    await refreshAll()
    return res.deleted
  }, {
    successTitle: n => `Deleted ${n} term${n === 1 ? '' : 's'}`,
    errorTitle: "Couldn't delete selected terms",
    key: 'bulkDeleteTerms',
  })
}

const mergeSource = ref<AdminTerm | null>(null)
const mergeTargetId = ref('')
const mergeOpen = computed({
  get: () => mergeSource.value !== null,
  set: (v) => { if (!v) { mergeSource.value = null; mergeTargetId.value = '' } },
})
const merging = computed(() => isRunning('mergeTerm'))
const mergeTargetOptions = computed(() =>
  terms.value
    .filter(t => t.id !== mergeSource.value?.id)
    .map(t => ({ label: `${t.name} (${t.slug})`, value: t.id })),
)

function openMerge(term: AdminTerm) {
  mergeSource.value = term
  mergeTargetId.value = mergeTargetOptions.value[0]?.value ?? ''
}

async function mergeTerms() {
  const tax = activeTaxonomy.value
  const src = mergeSource.value
  if (!tax || !src || !mergeTargetId.value) return
  const url: string = `/api/v1/taxonomies/${tax.id}/terms/merge`
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'POST', body: { sourceTermId: src.id, targetTermId: mergeTargetId.value } })
    mergeSource.value = null
    mergeTargetId.value = ''
    selectedTermIds.value = new Set()
    await refreshAll()
  }, { successTitle: `Merged "${src.name}"`, errorTitle: "Couldn't merge terms", key: 'mergeTerm' })
}
</script>

<template>
  <AdminPage
    title="Categories & tags"
    description="Manage categories, tags, and your own custom groupings (taxonomies) for your content."
    width="wide"
  >
    <template #actions>
      <UButton icon="i-lucide-plus" @click="openTaxonomyModal(null)">New taxonomy</UButton>
    </template>

    <div class="grid grid-cols-1 lg:grid-cols-5 gap-6">
      <!-- Taxonomy list -->
      <div class="space-y-3 lg:col-span-2">
        <UCard
          v-for="tax in data.taxonomies"
          :key="tax.id"
          class="cursor-pointer transition-shadow hover:shadow-md"
          :class="activeId === tax.id ? 'ring-2 ring-primary-500' : ''"
          @click="selectTaxonomy(tax)"
        >
          <div class="flex items-start justify-between gap-3">
            <div class="flex items-start gap-3 min-w-0">
              <div class="w-9 h-9 shrink-0 rounded-lg bg-primary-50 dark:bg-primary-900/30 flex items-center justify-center">
                <UIcon :name="tax.isHierarchical ? 'i-lucide-folder-tree' : 'i-lucide-tag'" class="w-4 h-4 text-primary-600 dark:text-primary-400" />
              </div>
              <div class="min-w-0">
                <p class="font-medium text-sm text-gray-900 dark:text-white">{{ tax.name }}</p>
                <p class="text-xs text-gray-400 font-mono">/{{ tax.slug }}</p>
                <div class="flex flex-wrap gap-1 mt-1.5">
                  <UBadge :label="tax.isHierarchical ? 'Hierarchical' : 'Flat'" variant="soft" size="xs" />
                  <UBadge :label="`${tax.termCount} term${tax.termCount === 1 ? '' : 's'}`" variant="soft" color="neutral" size="xs" />
                  <UBadge
                    :label="tax.contentTypes.length ? tax.contentTypes.join(', ') : 'All content types'"
                    variant="outline"
                    color="neutral"
                    size="xs"
                  />
                  <UBadge v-if="tax.noindex" label="noindex" variant="soft" color="warning" size="xs" />
                </div>
              </div>
            </div>
            <div class="flex items-center gap-1 shrink-0">
              <UButton
                icon="i-lucide-pencil"
                size="xs"
                variant="ghost"
                color="neutral"
                :aria-label="`Edit ${tax.name}`"
                @click.stop="openTaxonomyModal(tax)"
              />
              <UButton
                v-if="canDeleteTaxonomy"
                icon="i-lucide-trash-2"
                size="xs"
                color="error"
                variant="ghost"
                :aria-label="`Delete ${tax.name}`"
                @click.stop="deleteTaxonomyTarget = tax"
              />
            </div>
          </div>
        </UCard>
        <div v-if="data.taxonomies.length === 0" class="text-center py-12 text-gray-400">
          <UIcon name="i-lucide-tag" class="w-10 h-10 mx-auto mb-3 opacity-30" />
          <p class="text-sm">No taxonomies yet. Create one to start organising content.</p>
        </div>
      </div>

      <!-- Terms panel -->
      <div v-if="activeTaxonomy" class="lg:col-span-3">
        <UCard>
          <template #header>
            <div class="flex items-center justify-between gap-3">
              <div>
                <p class="font-semibold text-sm text-gray-900 dark:text-white">{{ activeTaxonomy.name }}</p>
                <a :href="`/${activeTaxonomy.slug}`" target="_blank" class="text-xs text-primary-500 hover:underline">View overview page ↗</a>
              </div>
              <div class="flex items-center gap-2">
                <UInput v-model="search" icon="i-lucide-search" placeholder="Filter terms…" size="sm" class="w-40" />
                <UButton size="sm" icon="i-lucide-plus" @click="openTermModal(null)">Add term</UButton>
              </div>
            </div>
          </template>

          <div v-if="loadingTerms && terms.length === 0" class="py-6 flex justify-center">
            <UIcon name="i-lucide-loader-2" class="w-5 h-5 animate-spin text-gray-400" />
          </div>

          <div v-else-if="visibleTerms.length > 0" class="space-y-2">
            <div v-if="selectedTermIds.size > 0" class="flex flex-wrap items-center gap-2 rounded-lg border border-primary-200 dark:border-primary-900 bg-primary-50/60 dark:bg-primary-950/30 px-3 py-1.5 text-xs">
              <span class="font-medium text-gray-900 dark:text-white">{{ selectedTermIds.size }} selected</span>
              <UButton size="xs" variant="soft" color="error" icon="i-lucide-trash-2" :loading="bulkDeleting" @click="bulkDeleteOpen = true">Delete selected</UButton>
              <UButton size="xs" variant="ghost" color="neutral" class="ml-auto" @click="toggleAllTerms(false)">Clear</UButton>
            </div>
            <div v-else class="flex items-center gap-2 px-1 pb-1 text-xs text-gray-400">
              <UCheckbox :model-value="allTermsSelected" aria-label="Select all terms" @update:model-value="(v: boolean | 'indeterminate') => toggleAllTerms(v === true)" />
              <span>Select all</span>
            </div>

            <ul class="divide-y divide-gray-100 dark:divide-gray-800">
              <li
                v-for="term in shownTerms"
                :key="term.id"
                class="flex items-center justify-between gap-2 py-2 pr-1 group"
                :style="{ paddingLeft: `${term.depth * 1.25 + 0.25}rem` }"
              >
                <div class="flex items-center gap-2.5 min-w-0">
                  <UCheckbox
                    :model-value="selectedTermIds.has(term.id)"
                    :aria-label="`Select ${term.name}`"
                    @update:model-value="(v: boolean | 'indeterminate') => toggleTerm(term.id, v === true)"
                  />
                  <div class="min-w-0">
                    <div class="flex items-center gap-2">
                      <UIcon v-if="term.depth > 0" name="i-lucide-corner-down-right" class="w-3.5 h-3.5 text-gray-300 shrink-0" />
                      <span class="text-sm font-medium text-gray-900 dark:text-white truncate">{{ term.name }}</span>
                      <span class="text-xs text-gray-400 font-mono truncate">{{ term.slug }}</span>
                      <span v-if="search && term.parentId" class="text-xs text-gray-400">in {{ parentName(term) }}</span>
                    </div>
                    <p v-if="term.description" class="text-xs text-gray-400 mt-0.5 truncate">{{ term.description }}</p>
                  </div>
                </div>
                <div class="flex items-center gap-0.5 shrink-0">
                  <UButton
                    :to="contentLinkFor(term)"
                    size="xs"
                    variant="ghost"
                    color="neutral"
                    :label="String(term.count)"
                    icon="i-lucide-file-text"
                    :aria-label="`${term.count} items tagged ${term.name}`"
                  />
                  <template v-if="!search">
                    <UButton icon="i-lucide-arrow-up" size="xs" variant="ghost" color="neutral" :disabled="reordering || !canMove(term, -1)" aria-label="Move up" @click="move(term, -1)" />
                    <UButton icon="i-lucide-arrow-down" size="xs" variant="ghost" color="neutral" :disabled="reordering || !canMove(term, 1)" aria-label="Move down" @click="move(term, 1)" />
                  </template>
                  <UButton icon="i-lucide-pencil" size="xs" variant="ghost" color="neutral" :aria-label="`Edit ${term.name}`" @click="openTermModal(term)" />
                  <UButton icon="i-lucide-trash-2" size="xs" variant="ghost" color="error" :aria-label="`Delete ${term.name}`" @click="deleteTermTarget = term" />
                  <UDropdownMenu :items="moreTermActions(term)">
                    <UButton icon="i-lucide-ellipsis" size="xs" variant="ghost" color="neutral" :aria-label="`More actions for ${term.name}`" />
                  </UDropdownMenu>
                </div>
              </li>
            </ul>
            <div v-if="hiddenTermCount > 0" class="flex items-center justify-between gap-2 px-1 pt-1 text-xs text-gray-400">
              <span>Showing {{ shownTerms.length }} of {{ visibleTerms.length }} — use the filter to find one.</span>
              <UButton size="xs" variant="soft" color="neutral" @click="shownCount += TERMS_PAGE">
                Show {{ Math.min(TERMS_PAGE, hiddenTermCount) }} more
              </UButton>
            </div>
          </div>
          <p v-if="!loadingTerms && visibleTerms.length === 0" class="text-sm text-gray-400 py-2">
            {{ search ? 'No matching terms.' : 'No terms yet.' }}
          </p>

          <template #footer>
            <form class="flex gap-2" @submit.prevent="quickAdd">
              <UInput v-model="quickName" placeholder="Quick add a term…" class="flex-1" size="sm" />
              <UButton type="submit" size="sm" :loading="quickAdding" icon="i-lucide-plus">Add</UButton>
            </form>
          </template>
        </UCard>
      </div>
      <div v-else class="lg:col-span-3 flex items-center justify-center rounded-xl border-2 border-dashed border-gray-200 dark:border-gray-700 h-48">
        <p class="text-sm text-gray-400">Select a taxonomy to manage its terms</p>
      </div>
    </div>

    <AdminTaxonomiesFormModal v-model:open="taxonomyModalOpen" :taxonomy="editingTaxonomy" @saved="refreshAll" />
    <AdminTaxonomiesTermModal
      v-if="activeTaxonomy"
      v-model:open="termModalOpen"
      :taxonomy="activeTaxonomy"
      :terms="terms"
      :term="editingTerm"
      :default-parent-id="newTermParentId"
      @saved="refreshAll"
    />

    <!-- Delete taxonomy -->
    <UModal v-model:open="deleteTaxonomyOpen" :title="`Delete ${deleteTaxonomyTarget?.name ?? 'taxonomy'}?`">
      <template #body>
        <p class="text-sm text-gray-600 dark:text-gray-400">
          This permanently deletes the taxonomy and its {{ deleteTaxonomyTarget?.termCount ?? 0 }} term(s). Content keeps existing but loses these assignments, and the archive pages stop working.
        </p>
      </template>
      <template #footer>
        <UButton variant="ghost" @click="deleteTaxonomyTarget = null">Cancel</UButton>
        <UButton color="error" :loading="deletingTaxonomy" @click="deleteTaxonomy">Delete</UButton>
      </template>
    </UModal>

    <!-- Delete term -->
    <UModal v-model:open="deleteTermOpen" :title="`Delete ${deleteTermTarget?.name ?? 'term'}?`">
      <template #body>
        <div class="text-sm text-gray-600 dark:text-gray-400 space-y-2">
          <p>
            {{ deleteTermTarget?.count ? `It's assigned to ${deleteTermTarget.count} item(s), which will lose it.` : 'No content uses it.' }}
            Its archive page will stop working.
          </p>
          <p v-if="deleteTermChildren">Its {{ deleteTermChildren }} sub-term(s) move up one level.</p>
        </div>
      </template>
      <template #footer>
        <UButton variant="ghost" @click="deleteTermTarget = null">Cancel</UButton>
        <UButton color="error" :loading="deletingTerm" @click="deleteTerm">Delete</UButton>
      </template>
    </UModal>

    <!-- Bulk delete terms -->
    <UModal v-model:open="bulkDeleteOpen" :title="`Delete ${selectedTermIds.size} selected term${selectedTermIds.size === 1 ? '' : 's'}?`">
      <template #body>
        <p class="text-sm text-gray-600 dark:text-gray-400">
          This permanently removes the selected terms from all content items and deletes their archive pages. Surviving sub-terms move to the top level.
        </p>
      </template>
      <template #footer>
        <UButton variant="ghost" @click="bulkDeleteOpen = false">Cancel</UButton>
        <UButton color="error" :loading="bulkDeleting" @click="bulkDeleteTerms">Delete</UButton>
      </template>
    </UModal>

    <!-- Merge term -->
    <UModal v-model:open="mergeOpen" :title="`Merge &quot;${mergeSource?.name ?? ''}&quot;`">
      <template #body>
        <div class="space-y-4">
          <p class="text-sm text-gray-600 dark:text-gray-400">
            All content tagged <strong>{{ mergeSource?.name }}</strong> will be moved to the chosen term, and <strong>{{ mergeSource?.name }}</strong> will be deleted.
          </p>
          <UFormField label="Merge into">
            <USelect v-model="mergeTargetId" :items="mergeTargetOptions" class="w-full" />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <UButton variant="ghost" @click="mergeOpen = false">Cancel</UButton>
        <UButton :loading="merging" :disabled="!mergeTargetId" icon="i-lucide-git-merge" @click="mergeTerms">Merge</UButton>
      </template>
    </UModal>
  </AdminPage>
</template>

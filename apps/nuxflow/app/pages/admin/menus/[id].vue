<script setup lang="ts">
import { SITE_LANGUAGES } from '#shared/lib/site-locale'
import { hiddenPageReason, isMenuIcon, MENU_AUDIENCES, type MenuAudience, type AdminMenuDetail, type MenuLink, type MenuItem } from '#shared/lib/menu-types'
definePageMeta({ layout: 'admin', middleware: ['auth'] })

const route = useRoute()
const id = route.params.id as string
const { run, isRunning } = useAdminAction()

// ── Load menu ─────────────────────────────────────────────────────────────────
const { data: menuData, refresh } = await useAsyncData(`menu-${id}`, () =>
  $fetch<AdminMenuDetail>(`/api/v1/menus/${id}`),
  { server: false },
)

useHead({ title: computed(() => menuData.value?.name ?? 'Edit menu') })

const name = ref('')
const location = ref<'header' | 'footer' | 'sidebar' | null>(null)
const locationModel = computed({
  get: () => location.value ?? undefined,
  set: (v: string | undefined) => { location.value = (v as 'header' | 'footer' | 'sidebar') ?? null },
})
const items = ref<MenuItem[]>([])
// Which language this menu is for. 'site' = the site's own, which every language without a
// menu of its own also shows (with links swapped to that language's translations).
const locale = ref('site')
const localeOptions = computed(() => [
  { label: 'Site language (all languages)', value: 'site' },
  ...SITE_LANGUAGES.map(l => ({ label: l.label, value: l.value })),
])

const AUDIENCE_LABELS: Record<MenuAudience, string> = { 'signed-in': 'Signed in only', 'signed-out': 'Signed out only', 'members': 'Members only' }

// The optional icon and nofollow/sponsored choice, kept only when they're valid.
function linkExtras(raw: Record<string, unknown>): Pick<MenuLink, 'icon' | 'rel' | 'show'> {
  return {
    ...((MENU_AUDIENCES as readonly unknown[]).includes(raw.show) ? { show: raw.show as MenuAudience } : {}),
    ...(isMenuIcon(raw.icon) ? { icon: raw.icon } : {}),
    ...(raw.rel === 'nofollow' || raw.rel === 'sponsored' ? { rel: raw.rel } : {}),
  }
}

function normalizeItem(raw: Record<string, unknown>): MenuItem {
  const id = String(raw.id ?? (Date.now().toString(36) + Math.random().toString(36).slice(2, 6)))
  const type: MenuItem['type'] = raw.type === 'heading' ? 'heading' : raw.type === 'page' ? 'page' : (raw.url ? 'url' : 'page')
  const children = ((raw.children as Record<string, unknown>[]) ?? []).map(c => ({
    id: String(c.id ?? (Date.now().toString(36) + Math.random().toString(36).slice(2, 6))),
    label: String(c.label ?? ''),
    type: (c.type === 'page' ? 'page' : (c.url ? 'url' : 'page')) as 'page' | 'url',
    url: c.url as string | undefined,
    contentId: c.contentId as string | undefined,
    slug: c.slug as string | undefined,
    target: (c.target === '_blank' ? '_blank' : '_self') as '_self' | '_blank',
    ...linkExtras(c),
  }))
  return {
    id,
    label: String(raw.label ?? ''),
    type,
    url: raw.url as string | undefined,
    contentId: raw.contentId as string | undefined,
    slug: raw.slug as string | undefined,
    target: (raw.target === '_blank' ? '_blank' : '_self') as '_self' | '_blank',
    ...(raw.style === 'button' ? { style: 'button' as const } : {}),
    ...linkExtras(raw),
    children,
  }
}

const savedSnapshot = ref('')
const currentSnapshot = computed(() => JSON.stringify({
  name: name.value,
  location: location.value,
  locale: locale.value,
  items: items.value,
}))
const dirty = computed(() => savedSnapshot.value !== '' && currentSnapshot.value !== savedSnapshot.value)

useUnsavedChangesGuard(() => dirty.value, { description: "Your menu changes aren't saved yet." })

watch(menuData, (val) => {
  // A load never overwrites changes not saved yet (the page can fetch twice on first load).
  if (!val || dirty.value) return
  name.value = val.name
  location.value = val.location as 'header' | 'footer' | 'sidebar' | null
  locale.value = val.locale ?? 'site'
  items.value = (val.items as Record<string, unknown>[]).map(normalizeItem)
  savedSnapshot.value = currentSnapshot.value
}, { immediate: true })

onMounted(() => {
  if (!menuData.value) refresh()
})

const locationOptions = [
  { label: 'Header', value: 'header' },
  { label: 'Footer', value: 'footer' },
  { label: 'Sidebar', value: 'sidebar' },
]

// Top-level items a link can go under (never the item itself).
function parentChoices(exceptId?: string) {
  return items.value.filter(i => i.id !== exceptId).map(i => ({ id: i.id, label: i.label || 'Untitled' }))
}

function addItem(link: MenuLink, parentId: string | null) {
  const parent = parentId ? items.value.find(i => i.id === parentId) : null
  if (parent) parent.children.push(link)
  else items.value.push({ ...link, children: [] })
}

// ── Editing an item ───────────────────────────────────────────────────────────
// Which item is open, and where it is now (null parent = top level).
const editing = ref<{ link: MenuLink; parentId: string | null } | null>(null)
const editingHasChildren = computed(() => {
  const e = editing.value
  return !!e && !e.parentId && (items.value.find(i => i.id === e.link.id)?.children.length ?? 0) > 0
})

function startEdit(link: MenuLink, parentId: string | null) {
  editing.value = { link: { ...link }, parentId }
}

// Replaces the item where it was, or moves it to its new place (the end of that list).
function saveEdit(link: MenuLink, newParentId: string | null) {
  const e = editing.value
  if (!e) return
  editing.value = null
  if (e.parentId) {
    const siblings = items.value.find(i => i.id === e.parentId)?.children
    const index = siblings?.findIndex(l => l.id === link.id) ?? -1
    if (!siblings || index < 0) return
    if (newParentId === e.parentId) siblings[index] = link
    else { siblings.splice(index, 1); addItem(link, newParentId) }
    return
  }
  const index = items.value.findIndex(i => i.id === link.id)
  if (index < 0) return
  const children = items.value[index]!.children
  if (newParentId === null) items.value[index] = { ...link, children }
  else if (!children.length) { items.value.splice(index, 1); addItem(link, newParentId) }
}

function removeItem(itemId: string, parentId?: string) {
  if (parentId) {
    const parent = items.value.find(i => i.id === parentId)
    if (parent) parent.children = parent.children.filter(c => c.id !== itemId)
  } else {
    items.value = items.value.filter(i => i.id !== itemId)
  }
}

function moveItem(index: number, direction: -1 | 1, parentId?: string) {
  const list = parentId ? (items.value.find(i => i.id === parentId)?.children ?? []) : items.value
  const newIndex = index + direction
  if (newIndex < 0 || newIndex >= list.length) return
  ;[list[index], list[newIndex]] = [list[newIndex]!, list[index]!]
}

// ── Native HTML5 drag-and-drop reordering (SSR-safe, zero extra bundle) ──────
const dragState = ref<{ kind: 'top'; index: number } | { kind: 'child'; parentId: string; index: number } | null>(null)
const dragOverKey = ref<string | null>(null)

function onTopDragStart(index: number, e: DragEvent) {
  dragState.value = { kind: 'top', index }
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
}

function onTopDrop(targetIndex: number) {
  const state = dragState.value
  dragState.value = null
  dragOverKey.value = null
  if (!state || state.kind !== 'top' || state.index === targetIndex) return
  const [moved] = items.value.splice(state.index, 1)
  if (moved) items.value.splice(targetIndex, 0, moved)
}

function onChildDragStart(parentId: string, index: number, e: DragEvent) {
  dragState.value = { kind: 'child', parentId, index }
  if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move'
}

function onChildDrop(targetParentId: string, targetIndex: number) {
  const state = dragState.value
  dragState.value = null
  dragOverKey.value = null
  if (!state || state.kind !== 'child') return
  const srcParent = items.value.find(i => i.id === state.parentId)
  const dstParent = items.value.find(i => i.id === targetParentId)
  if (!srcParent || !dstParent) return
  if (state.parentId === targetParentId && state.index === targetIndex) return
  const [moved] = srcParent.children.splice(state.index, 1)
  if (moved) dstParent.children.splice(targetIndex, 0, moved)
}

function onDragEnd() {
  dragState.value = null
  dragOverKey.value = null
}

// ── Save ──────────────────────────────────────────────────────────────────────
const saving = computed(() => isRunning('save'))

async function save() {
  await run(async () => {
    await $fetch<Record<string, unknown>>(`/api/v1/menus/${id}`, {
      method: 'PATCH',
      body: { name: name.value, location: location.value, locale: locale.value === 'site' ? null : locale.value, items: items.value },
    })
    // Saved: the reload may now replace the items with the stored ones.
    savedSnapshot.value = currentSnapshot.value
    await refresh()
  }, { successTitle: 'Menu saved', errorTitle: "Couldn't save menu", key: 'save' })
}

// Page links' pages as the server last saw them (current address, published or not). Only
// links that were in the menu when it loaded are checked; one added since shows its slug
// until the menu is saved.
const pages = computed(() => menuData.value?.pages ?? {})
const checkedIds = computed(() => new Set(((menuData.value?.items ?? []) as Record<string, unknown>[])
  .flatMap(i => [i, ...((i.children as Record<string, unknown>[] | undefined) ?? [])])
  .map(l => l.contentId).filter((v): v is string => typeof v === 'string')))

function itemHref(item: MenuItem | MenuLink) {
  if (item.type === 'heading') return 'opens its drop-down'
  if (item.type === 'url') return item.url ?? '#'
  const page = item.contentId ? pages.value[item.contentId] : undefined
  if (page) return page.path
  return item.slug === 'home' ? '/' : item.slug ? `/${item.slug}` : '#'
}

/** Why the site hides this link (a deleted, unpublished or non-public page); null if it shows. */
function hiddenNote(item: MenuItem | MenuLink): string | null {
  if (item.type === 'heading') return 'children' in item && item.children.length ? null : 'Not shown until it has links under it'
  if (item.type === 'url' || !item.contentId || !checkedIds.value.has(item.contentId)) return null
  return hiddenPageReason(pages.value[item.contentId])
}
</script>

<template>
  <AdminPage back-to="/admin/menus" back-label="Navigation" width="default">
    <template #title>
      <div class="flex items-center gap-2.5">
        <h1 class="text-xl font-semibold tracking-tight text-highlighted">{{ name || 'Edit menu' }}</h1>
        <UBadge v-if="dirty" color="warning" variant="soft" size="xs">Unsaved changes</UBadge>
      </div>
    </template>
    <template #actions>
      <UButton icon="i-lucide-save" :loading="saving" @click="save">Save</UButton>
    </template>

    <!-- Only once the menu has loaded: a load landing after an item was added replaced the
    items with the saved ones, losing it. -->
    <div v-if="!menuData" class="flex items-center gap-2 text-sm text-muted py-8">
      <UIcon name="i-lucide-loader-2" class="w-4 h-4 animate-spin" /> Loading menu…
    </div>
    <div v-else class="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <!-- Item list (left, 2/3) -->
      <div class="lg:col-span-2 space-y-3">
        <div class="flex items-center justify-between">
          <h2 class="text-sm font-semibold text-gray-700 dark:text-gray-300">Menu items</h2>
          <span v-if="items.length > 1" class="text-xs text-gray-400">Drag handles to reorder</span>
        </div>

        <!-- Empty state -->
        <div v-if="items.length === 0" class="border-2 border-dashed border-gray-200 dark:border-gray-700 rounded-xl p-8 text-center text-sm text-gray-400">
          No items yet — add links below
        </div>

        <!-- Item rows (drag-and-drop + arrow buttons for keyboard/touch) -->
        <div v-else class="space-y-2">
          <div
            v-for="(item, i) in items"
            :key="item.id"
            draggable="true"
            class="bg-white dark:bg-gray-900 border rounded-xl overflow-hidden transition-colors"
            :class="dragOverKey === `top:${item.id}` ? 'border-primary-500 ring-1 ring-primary-500' : 'border-gray-200 dark:border-gray-800'"
            @dragstart="onTopDragStart(i, $event)"
            @dragover.prevent="dragState?.kind === 'top' && (dragOverKey = `top:${item.id}`)"
            @dragleave="dragOverKey === `top:${item.id}` && (dragOverKey = null)"
            @drop.prevent="onTopDrop(i)"
            @dragend="onDragEnd"
          >
            <!-- Top-level item -->
            <div class="flex items-center gap-3 px-4 py-3">
              <span class="cursor-grab active:cursor-grabbing text-gray-300 hover:text-gray-500 dark:hover:text-gray-300 shrink-0" title="Drag to reorder">
                <UIcon name="i-lucide-grip-vertical" class="w-4 h-4" />
              </span>
              <UIcon
                :name="item.type === 'heading' ? 'i-lucide-heading' : item.type === 'url' ? 'i-lucide-link' : 'i-lucide-file-text'"
                class="w-4 h-4 text-gray-400 shrink-0"
              />
              <div class="flex-1 min-w-0">
                <UIcon v-if="item.icon" :name="`i-lucide-${item.icon}`" class="size-4 text-gray-500 inline align-text-bottom mr-1" />
                <span class="text-sm font-medium text-gray-900 dark:text-white">{{ item.label }}</span>
                <span class="text-xs text-gray-400 ml-2">{{ itemHref(item) }}</span>
                <span v-if="item.target === '_blank'" class="ml-1 text-xs text-gray-400">(new tab)</span>
                <span v-if="item.rel && item.type === 'url'" class="ml-1 text-xs text-gray-400">({{ item.rel }})</span>
                <UBadge v-if="item.show" variant="soft" size="xs" color="neutral" class="ml-2" data-testid="menu-link-audience">{{ AUDIENCE_LABELS[item.show] }}</UBadge>
                <UBadge v-if="item.style === 'button' && !item.children.length" color="primary" variant="soft" size="xs" class="ml-2">Button</UBadge>
                <UBadge v-if="hiddenNote(item)" color="warning" variant="soft" size="xs" class="ml-2" data-testid="menu-link-hidden">{{ hiddenNote(item) }}</UBadge>
              </div>
              <div class="flex items-center gap-1 shrink-0">
                <UButton variant="ghost" size="xs" icon="i-lucide-pencil" :aria-label="`Edit ${item.label}`" @click="startEdit(item, null)" />
                <UButton variant="ghost" size="xs" icon="i-lucide-chevron-up" :disabled="i === 0" :aria-label="`Move ${item.label} up`" @click="moveItem(i, -1)" />
                <UButton variant="ghost" size="xs" icon="i-lucide-chevron-down" :disabled="i === items.length - 1" :aria-label="`Move ${item.label} down`" @click="moveItem(i, 1)" />
                <UButton variant="ghost" size="xs" icon="i-lucide-trash-2" color="error" class="!text-red-500 dark:!text-red-400 hover:!bg-red-50 dark:hover:!bg-red-950/20" :aria-label="`Remove ${item.label}`" @click="removeItem(item.id)" />
              </div>
            </div>

            <!-- Children (drag within or across parents) -->
            <div v-if="item.children.length > 0" class="border-t border-gray-100 dark:border-gray-800">
              <div
                v-for="(child, ci) in item.children"
                :key="child.id"
                draggable="true"
                class="flex items-center gap-3 pl-10 pr-4 py-2.5 border-b border-gray-50 dark:border-gray-800/50 last:border-0 transition-colors"
                :class="dragOverKey === `child:${child.id}` ? 'bg-primary-50/50 dark:bg-primary-950/30' : ''"
                @dragstart.stop="onChildDragStart(item.id, ci, $event)"
                @dragover.prevent.stop="dragState?.kind === 'child' && (dragOverKey = `child:${child.id}`)"
                @dragleave="dragOverKey === `child:${child.id}` && (dragOverKey = null)"
                @drop.prevent.stop="onChildDrop(item.id, ci)"
                @dragend="onDragEnd"
              >
                <span class="cursor-grab active:cursor-grabbing text-gray-300 hover:text-gray-500 dark:hover:text-gray-300 shrink-0" title="Drag to reorder">
                  <UIcon name="i-lucide-grip-vertical" class="w-3.5 h-3.5" />
                </span>
                <UIcon
                  :name="child.type === 'url' ? 'i-lucide-link' : 'i-lucide-file-text'"
                  class="w-3.5 h-3.5 text-gray-300 shrink-0"
                />
                <div class="flex-1 min-w-0">
                  <UIcon v-if="child.icon" :name="`i-lucide-${child.icon}`" class="size-4 text-gray-500 inline align-text-bottom mr-1" />
                  <span class="text-sm text-gray-700 dark:text-gray-300">{{ child.label }}</span>
                  <span class="text-xs text-gray-400 ml-2">{{ itemHref(child) }}</span>
                  <span v-if="child.target === '_blank'" class="ml-1 text-xs text-gray-400">(new tab)</span>
                  <span v-if="child.rel && child.type === 'url'" class="ml-1 text-xs text-gray-400">({{ child.rel }})</span>
                  <UBadge v-if="child.show" variant="soft" size="xs" color="neutral" class="ml-2">{{ AUDIENCE_LABELS[child.show] }}</UBadge>
                  <UBadge v-if="hiddenNote(child)" color="warning" variant="soft" size="xs" class="ml-2" data-testid="menu-link-hidden">{{ hiddenNote(child) }}</UBadge>
                </div>
                <div class="flex items-center gap-1 shrink-0">
                  <UButton variant="ghost" size="xs" icon="i-lucide-pencil" :aria-label="`Edit ${child.label}`" @click="startEdit(child, item.id)" />
                  <UButton variant="ghost" size="xs" icon="i-lucide-chevron-up" :disabled="ci === 0" :aria-label="`Move ${child.label} up`" @click="moveItem(ci, -1, item.id)" />
                  <UButton variant="ghost" size="xs" icon="i-lucide-chevron-down" :disabled="ci === item.children.length - 1" :aria-label="`Move ${child.label} down`" @click="moveItem(ci, 1, item.id)" />
                  <UButton variant="ghost" size="xs" icon="i-lucide-trash-2" color="error" class="!text-red-500 dark:!text-red-400 hover:!bg-red-50 dark:hover:!bg-red-950/20" :aria-label="`Remove ${child.label}`" @click="removeItem(child.id, item.id)" />
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- Add item form -->
        <div class="bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-xl p-4 space-y-3">
          <h3 class="text-sm font-semibold text-gray-700 dark:text-gray-300">Add item</h3>
          <AdminMenusItemForm :parents="parentChoices()" submit-label="Add to menu" @submit="addItem" />
        </div>
      </div>

      <!-- Settings sidebar (right, 1/3) -->
      <div class="space-y-4">
        <UCard>
          <template #header>
            <h3 class="text-base font-bold text-gray-900 dark:text-white">Menu settings</h3>
          </template>
          <div class="space-y-4">
            <UFormField label="Menu name">
              <UInput v-model="name" placeholder="My Menu" />
            </UFormField>
            <UFormField label="Location" hint="Assign this menu to a slot on your site">
              <USelect
                v-model="locationModel"
                :items="locationOptions"
                placeholder="No location"
              />
            </UFormField>
            <UFormField label="Language" hint="A menu for one language replaces the site's on pages in that language.">
              <USelect v-model="locale" :items="localeOptions" />
            </UFormField>
          </div>
        </UCard>

        <!-- Live preview -->
        <UCard>
          <template #header>
            <h3 class="text-base font-bold text-gray-900 dark:text-white">Preview</h3>
          </template>
          <nav class="flex flex-col gap-1">
            <div v-if="items.length === 0" class="text-xs text-gray-400 py-2">No items</div>
            <template v-for="item in items" :key="item.id">
              <div class="text-sm font-medium text-gray-800 dark:text-gray-200 px-2 py-1 rounded hover:bg-gray-50 dark:hover:bg-gray-800">
                {{ item.label }}
              </div>
              <div v-for="child in item.children" :key="child.id" class="text-sm text-gray-600 dark:text-gray-400 pl-6 py-0.5">
                └ {{ child.label }}
              </div>
            </template>
          </nav>
        </UCard>
      </div>
    </div>

    <UModal :open="!!editing" title="Edit menu item" @update:open="(v: boolean) => { if (!v) editing = null }">
      <template #body>
        <AdminMenusItemForm
          v-if="editing"
          :initial="editing.link"
          :initial-parent-id="editing.parentId"
          :parents="parentChoices(editing.link.id)"
          :can-nest="!editingHasChildren"
          submit-label="Save item"
          @submit="saveEdit"
          @cancel="editing = null"
        />
      </template>
    </UModal>
  </AdminPage>
</template>

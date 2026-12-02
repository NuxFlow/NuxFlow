<script setup lang="ts">
import type { AdminSearchGroup, AdminSearchItem, AdminSearchResponse } from '#shared/lib/admin-search-types'

const open = defineModel<boolean>('open', { default: false })

const router = useRouter()
const access = useAdminAccessState()

const query = ref('')
const loading = ref(false)
const remoteItems = ref<AdminSearchItem[]>([])
const activeIndex = ref(0)
const inputRef = ref<HTMLInputElement | null>(null)

interface PaletteEntry {
  id: string
  group: string
  title: string
  subtitle?: string | null
  badge?: string | null
  to: string
  icon: string
}

const GROUP_LABELS: Record<AdminSearchGroup, string> = {
  content: 'Content',
  media: 'Media',
  forms: 'Forms',
  taxonomies: 'Categories & tags',
  menus: 'Navigation',
  users: 'Users',
  sites: 'Sites',
}

// Instant client-side navigation entries filtered by the user's permissions and active feature modules.
const navEntries = computed<PaletteEntry[]>(() => {
  const all = [...ADMIN_NAV, ...SUPER_ADMIN_NAV]
  return all
    .filter(item => !item.hidden && canAccessNavItem(item, access.value) && isNavItemEnabled(item, access.value))
    .map(item => ({
      id: `nav:${item.to}`,
      group: item.superAdminOnly ? 'Server Admin' : 'Go to',
      title: item.label,
      subtitle: item.group ? ADMIN_NAV_GROUPS[item.group].label : 'Admin',
      to: item.to,
      icon: item.icon,
    }))
})

const quickActions = computed<PaletteEntry[]>(() => {
  const actions: PaletteEntry[] = []
  const role = access.value?.role ?? null
  if (roleAtLeast(role, 'author')) {
    actions.push(
      { id: 'action:new-page', group: 'Quick actions', title: 'New page', subtitle: 'Create a new page', to: '/admin/content/new?type=page', icon: 'i-lucide-file-plus' },
    )
    if (access.value?.features?.blog !== false) {
      actions.push({ id: 'action:new-post', group: 'Quick actions', title: 'New post', subtitle: 'Write a new blog post', to: '/admin/content/new?type=post', icon: 'i-lucide-pen-line' })
    }
    if (access.value?.features?.events !== false) {
      actions.push({ id: 'action:new-event', group: 'Quick actions', title: 'New event', subtitle: 'Create an event', to: '/admin/content/new?type=event', icon: 'i-lucide-calendar-plus' })
    }
  }
  if (access.value?.isSuperAdmin) {
    actions.push(
      { id: 'action:new-site', group: 'Quick actions', title: 'New site', subtitle: 'Provision a new site', to: '/admin/super/sites/new', icon: 'i-lucide-plus-circle' },
    )
  }
  return actions
})

const allEntries = computed<PaletteEntry[]>(() => {
  const q = query.value.trim().toLowerCase()
  const matches = (entry: PaletteEntry) =>
    !q
    || entry.title.toLowerCase().includes(q)
    || (entry.subtitle?.toLowerCase().includes(q) ?? false)
    || entry.group.toLowerCase().includes(q)

  const results: PaletteEntry[] = []
  if (q.length >= 2) {
    for (const item of remoteItems.value) {
      results.push({
        id: item.id,
        group: GROUP_LABELS[item.group] ?? item.group,
        title: item.title,
        subtitle: item.subtitle,
        badge: item.badge,
        to: item.to,
        icon: item.icon,
      })
    }
  }
  for (const action of quickActions.value) {
    if (matches(action)) results.push(action)
  }
  for (const nav of navEntries.value) {
    if (matches(nav)) results.push(nav)
  }
  return results
})

const groupedEntries = computed(() => {
  const groups: Array<{ label: string; items: Array<PaletteEntry & { flatIndex: number }> }> = []
  const byLabel = new Map<string, Array<PaletteEntry & { flatIndex: number }>>()
  allEntries.value.forEach((entry, flatIndex) => {
    let list = byLabel.get(entry.group)
    if (!list) {
      list = []
      byLabel.set(entry.group, list)
      groups.push({ label: entry.group, items: list })
    }
    list.push({ ...entry, flatIndex })
  })
  return groups
})

let debounceTimer: ReturnType<typeof setTimeout> | null = null
let requestSeq = 0

watch(query, (val) => {
  activeIndex.value = 0
  if (debounceTimer) clearTimeout(debounceTimer)
  const trimmed = val.trim()
  if (trimmed.length < 2) {
    remoteItems.value = []
    loading.value = false
    return
  }
  loading.value = true
  const seq = ++requestSeq
  debounceTimer = setTimeout(async () => {
    try {
      const res = await $fetch<AdminSearchResponse>('/api/v1/admin/search', { query: { q: trimmed } })
      if (seq === requestSeq) remoteItems.value = res.items
    }
    catch {
      if (seq === requestSeq) remoteItems.value = []
    }
    finally {
      if (seq === requestSeq) loading.value = false
    }
  }, 180)
})

watch(open, (isOpen) => {
  if (isOpen) {
    query.value = ''
    remoteItems.value = []
    activeIndex.value = 0
    nextTick(() => inputRef.value?.focus())
  }
})

function selectEntry(entry: PaletteEntry | undefined) {
  if (!entry) return
  open.value = false
  void router.push(entry.to)
}

function onInputKeydown(e: KeyboardEvent) {
  const total = allEntries.value.length
  if (!total) return
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    activeIndex.value = (activeIndex.value + 1) % total
  }
  else if (e.key === 'ArrowUp') {
    e.preventDefault()
    activeIndex.value = (activeIndex.value - 1 + total) % total
  }
  else if (e.key === 'Enter') {
    e.preventDefault()
    selectEntry(allEntries.value[activeIndex.value])
  }
}

function onGlobalKeydown(e: KeyboardEvent) {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault()
    open.value = !open.value
  }
}

onMounted(() => {
  window.addEventListener('keydown', onGlobalKeydown)
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onGlobalKeydown)
  if (debounceTimer) clearTimeout(debounceTimer)
})
</script>

<template>
  <UModal
    v-model:open="open"
    title="Search admin"
    description="Jump to pages, content, media, forms, users and settings"
    :ui="{ content: 'sm:max-w-xl p-0 overflow-hidden', header: 'sr-only', body: 'p-0' }"
  >
    <template #body>
      <div class="flex items-center gap-2.5 border-b border-gray-200 dark:border-gray-800 px-3.5 py-2.5">
        <UIcon :name="loading ? 'i-lucide-loader-circle' : 'i-lucide-search'" class="size-4 text-gray-400 shrink-0" :class="{ 'animate-spin': loading }" />
        <input
          ref="inputRef"
          v-model="query"
          type="text"
          placeholder="Search pages, posts, media, forms, users, settings…"
          aria-label="Search everything in admin"
          class="flex-1 bg-transparent text-sm text-gray-900 dark:text-white placeholder:text-gray-400 focus:outline-none"
          @keydown="onInputKeydown"
        >
        <UKbd value="esc" size="sm" />
      </div>

      <div class="max-h-96 overflow-y-auto p-2" role="listbox" aria-label="Search results">
        <template v-if="groupedEntries.length">
          <div v-for="group in groupedEntries" :key="group.label" class="mb-2 last:mb-0">
            <div class="px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider text-gray-400">
              {{ group.label }}
            </div>
            <button
              v-for="item in group.items"
              :key="item.id"
              type="button"
              role="option"
              :aria-selected="item.flatIndex === activeIndex"
              class="w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left text-sm transition-colors cursor-pointer"
              :class="item.flatIndex === activeIndex
                ? 'bg-primary-500/10 text-primary-700 dark:text-primary-300'
                : 'text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800'"
              @mouseenter="activeIndex = item.flatIndex"
              @click="selectEntry(item)"
            >
              <UIcon :name="item.icon" class="size-4 shrink-0 text-gray-400" :class="{ 'text-primary-500': item.flatIndex === activeIndex }" />
              <div class="flex-1 min-w-0">
                <div class="font-medium truncate">{{ item.title }}</div>
                <div v-if="item.subtitle" class="text-xs text-gray-500 dark:text-gray-400 truncate">{{ item.subtitle }}</div>
              </div>
              <UBadge v-if="item.badge" color="neutral" variant="soft" size="xs" class="capitalize shrink-0">
                {{ item.badge }}
              </UBadge>
            </button>
          </div>
        </template>

        <div v-else class="py-10 text-center text-sm text-gray-500">
          {{ loading ? 'Searching…' : `No results for "${query.trim()}"` }}
        </div>
      </div>

      <div class="flex items-center justify-between border-t border-gray-200 dark:border-gray-800 px-3.5 py-2 text-xs text-gray-400">
        <div class="flex items-center gap-3">
          <span class="inline-flex items-center gap-1"><UKbd value="↑" size="sm" /><UKbd value="↓" size="sm" /> navigate</span>
          <span class="inline-flex items-center gap-1"><UKbd value="↵" size="sm" /> open</span>
        </div>
        <span>Type 2+ characters to search records</span>
      </div>
    </template>
  </UModal>
</template>

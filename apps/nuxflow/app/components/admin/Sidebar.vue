<script setup lang="ts">
import type { NavigationMenuItem } from '@nuxt/ui'

const props = defineProps<{ collapsed?: boolean }>()
const emit = defineEmits<{ toggleCollapse: [] }>()

const { user, signOutAndLeave } = useUserSession()
const route = useRoute()
const router = useRouter()

await fetchAdminAccess()
// Read through the shared state, not the fetched value, so the menu follows changes made
// on another admin page (e.g. Super Admin → Platform showing or hiding Plans/Usage, or
// Admin → Features hiding/showing modules).
const accessState = useAdminAccessState()
const access = computed(() => accessState.value ?? null)
const isSuperAdmin = computed(() => Boolean(access.value?.isSuperAdmin))

// Site Admin ↔ Server Admin mode: automatically follows the active route so deep links
// always land in the right workspace, and clicking the switcher navigates between them.
const routeMode = computed<'site' | 'server'>(() =>
  isSuperAdmin.value && (route.path === '/admin/super' || route.path.startsWith('/admin/super/'))
    ? 'server'
    : 'site',
)

// useRoute() only changes once the new page has loaded, so the workspace just clicked is
// shown straight away and dropped when the route catches up (or the navigation fails).
const switchingTo = ref<'site' | 'server' | null>(null)
const workspaceMode = computed(() => switchingTo.value ?? routeMode.value)
watch(() => route.path, () => { switchingTo.value = null })

const WORKSPACE_HOME = { site: '/admin', server: '/admin/super/sites' } as const

async function switchWorkspace(mode: 'site' | 'server') {
  if (mode === workspaceMode.value) return
  switchingTo.value = mode
  try {
    await router.push(WORKSPACE_HOME[mode])
  }
  finally {
    // Cancelled or sent elsewhere: show where we really are.
    if (router.currentRoute.value.path !== WORKSPACE_HOME[mode]) switchingTo.value = null
  }
}
// Fetches the other workspace's page code before the click lands.
function preloadWorkspace(mode: 'site' | 'server') {
  if (mode !== workspaceMode.value) void preloadRouteComponents(WORKSPACE_HOME[mode])
}

const inboxUnread = useInboxUnreadState()
const canSeeInbox = computed(() => (roleAtLeast(access.value?.role, 'editor') || !!access.value?.isSuperAdmin) && access.value?.features?.inbox !== false)
// The badge is drawn only after mount: the count is fetched in the browser (or set by the
// Inbox page after the sidebar has already been server-rendered), so SSR never knows it and
// drawing it during hydration was a mismatch (QA BUG-021).
const badgeReady = ref(false)
onMounted(() => {
  badgeReady.value = true
  if (canSeeInbox.value) void fetchInboxUnread()
})

// Filtered against the same rule table 02.admin-role-guard.global.ts enforces navigation
// against — see app/utils/admin-nav.ts. A user only ever sees links to sections their role
// can use AND whose feature module is currently switched on in Admin → Features.
function visibleEntries(items: AdminNavItem[]) {
  return groupNavItems(items.filter(item => !item.hidden && canAccessNavItem(item, access.value) && isNavItemEnabled(item, access.value)))
}

// The editor reports what it's editing; the list says so in its URL.
const editingType = useEditingContentType()
const contentType = computed(() => (route.path === '/admin/content' ? route.query.type : editingType.value))
const activeTo = computed(() => activeNavTo(route.path, contentType.value))
const activeGroup = computed(() => navGroupOf(activeTo.value))

// ── Which groups are open ────────────────────────────────────────────────────
// The server can't see this browser's choice, so the first render uses the default and the
// remembered groups follow once mounted (the same render on both sides, so no hydration mismatch).
const OPEN_GROUPS_KEY = 'nuxflow:admin-nav-open'

function withActiveGroup(groups: string[]) {
  return activeGroup.value && !groups.includes(activeGroup.value) ? [...groups, activeGroup.value] : groups
}

const openGroups = ref<string[]>(withActiveGroup([DEFAULT_OPEN_NAV_GROUP]))

onMounted(() => {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(OPEN_GROUPS_KEY) ?? 'null')
    if (Array.isArray(saved)) openGroups.value = withActiveGroup(saved.filter(g => typeof g === 'string'))
  }
  catch { /* Nothing readable remembered: keep the default. */ }
})

function setOpenGroups(groups: string | string[] | undefined) {
  openGroups.value = Array.isArray(groups) ? groups : []
  try {
    localStorage.setItem(OPEN_GROUPS_KEY, JSON.stringify(openGroups.value))
  }
  catch { /* Storage blocked: the menu still works, it just won't be remembered. */ }
}

// Arriving at a page opens its group. Only on arrival, so its group can still be closed.
watch(activeGroup, () => { openGroups.value = withActiveGroup(openGroups.value) })

// ── What the menu component draws ────────────────────────────────────────────
function linkClass(active: boolean) {
  return active ? 'nav-active' : 'text-toned hover:bg-elevated hover:text-highlighted'
}

function itemBadge(to: string): NavigationMenuItem['badge'] {
  if (to === '/admin/inbox' && badgeReady.value && inboxUnread.value > 0) {
    return {
      label: inboxUnread.value > 99 ? '99+' : String(inboxUnread.value),
      color: 'primary',
      variant: 'subtle',
    }
  }
  return undefined
}

function toFlatLink(item: AdminNavItem): NavigationMenuItem {
  const active = item.to === activeTo.value
  const badge = itemBadge(item.to)
  return { label: item.label, icon: item.icon, to: item.to, active, class: linkClass(active), ...(badge ? { badge } : {}) }
}

function toMenuItem(entry: AdminNavEntry): NavigationMenuItem {
  if (entry.kind === 'link') {
    return toFlatLink(entry.item)
  }
  // A group is only lit when the link it holds can't be seen.
  const holdsActive = entry.items.some(item => item.to === activeTo.value)
  const active = holdsActive && (props.collapsed || !openGroups.value.includes(entry.group))
  const groupClosed = props.collapsed || !openGroups.value.includes(entry.group)
  const groupBadge = groupClosed && entry.group === 'audience' ? itemBadge('/admin/inbox') : undefined
  return {
    label: entry.label,
    icon: entry.icon,
    value: entry.group,
    active,
    class: linkClass(active),
    ...(groupBadge ? { badge: groupBadge } : {}),
    children: entry.items.map(toFlatLink),
  }
}

// In Server Admin mode, show the flat platform links directly; in Site Admin mode, show the site groups.
const menuItems = computed<NavigationMenuItem[][]>(() => {
  if (workspaceMode.value === 'server') {
    const items = SUPER_ADMIN_NAV
      .filter(item => !item.hidden && canAccessNavItem(item, access.value))
      .map(toFlatLink)
    return items.length ? [items] : []
  }
  const siteEntries = visibleEntries(ADMIN_NAV).map(toMenuItem)
  return siteEntries.length ? [siteEntries] : []
})

const menuUi = {
  link: 'gap-2.5 px-2.5 py-1.5 rounded-lg text-sm',
  linkLeadingIcon: 'size-4 text-current group-hover:text-current',
  linkTrailingIcon: 'size-4 text-current group-hover:text-current',
  list: 'space-y-0.5',
  childList: 'mt-0.5 space-y-0.5',
  childLink: 'gap-2.5 items-center px-2.5 py-1.5 rounded-lg text-sm font-medium',
  childLinkIcon: 'size-4 text-current group-hover:text-current',
}
</script>

<template>
  <div class="h-full flex flex-col">
    <!-- Logo + collapse toggle -->
    <div
      class="h-16 flex items-center shrink-0 gap-2 border-b border-default"
      :class="collapsed ? 'px-2' : 'px-4'"
    >
      <NuxtLink to="/admin" class="flex items-center flex-1 min-w-0" aria-label="NuxFlow admin home">
        <NuxflowLogo v-if="collapsed" variant="mark-small" class="w-7 h-7 shrink-0" />
        <NuxflowLogo v-else variant="full" class="h-6 w-auto max-w-full" />
      </NuxtLink>
      <button
        type="button"
        class="hidden md:flex items-center justify-center w-7 h-7 rounded-lg text-muted hover:bg-elevated hover:text-highlighted transition-colors shrink-0 cursor-pointer"
        :title="collapsed ? 'Expand sidebar' : 'Collapse sidebar'"
        @click="emit('toggleCollapse')"
      >
        <UIcon :name="collapsed ? 'i-lucide-chevron-right' : 'i-lucide-chevron-left'" class="w-4 h-4" />
      </button>
      <button
        type="button"
        class="flex md:hidden items-center justify-center w-7 h-7 rounded-lg text-muted hover:bg-elevated hover:text-highlighted transition-colors shrink-0 cursor-pointer"
        title="Close navigation"
        aria-label="Close navigation"
        @click="emit('toggleCollapse')"
      >
        <UIcon name="i-lucide-x" class="w-4 h-4" />
      </button>
    </div>

    <!-- Site Admin ↔ Server Admin workspace switcher (Super Admins only) -->
    <div v-if="isSuperAdmin" class="shrink-0 border-b border-default" :class="collapsed ? 'p-2' : 'px-3 py-2.5'">
      <div v-if="collapsed" class="flex justify-center">
        <UTooltip :text="workspaceMode === 'server' ? 'Switch to Site Admin' : 'Switch to Server Admin'">
          <UButton
            :icon="workspaceMode === 'server' ? 'i-lucide-shield' : 'i-lucide-layout-grid'"
            :color="workspaceMode === 'server' ? 'warning' : 'neutral'"
            variant="soft"
            size="xs"
            :aria-label="workspaceMode === 'server' ? 'Switch to Site Admin' : 'Switch to Server Admin'"
            @click="switchWorkspace(workspaceMode === 'server' ? 'site' : 'server')"
          />
        </UTooltip>
      </div>
      <div v-else class="grid grid-cols-2 gap-1 p-1 rounded-lg bg-elevated border border-default">
        <button
          type="button"
          class="flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer"
          :class="workspaceMode === 'site'
            ? 'bg-default text-highlighted shadow-xs'
            : 'text-muted hover:text-highlighted'"
          @pointerenter="preloadWorkspace('site')"
          @click="switchWorkspace('site')"
        >
          <UIcon name="i-lucide-layout-grid" class="size-3.5 shrink-0" />
          <span>Site Admin</span>
        </button>
        <button
          type="button"
          class="flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer"
          :class="workspaceMode === 'server'
            ? 'bg-default text-highlighted shadow-xs'
            : 'text-muted hover:text-highlighted'"
          @pointerenter="preloadWorkspace('server')"
          @click="switchWorkspace('server')"
        >
          <UIcon name="i-lucide-shield" class="size-3.5 shrink-0" />
          <span>Server Admin</span>
        </button>
      </div>
    </div>

    <!-- Nav -->
    <div class="flex-1 overflow-y-auto py-3" :class="collapsed ? 'px-2' : 'px-2.5'">
      <UNavigationMenu
        :model-value="openGroups"
        :items="menuItems"
        :collapsed="collapsed"
        :ui="menuUi"
        orientation="vertical"
        color="neutral"
        variant="link"
        tooltip
        popover
        @update:model-value="setOpenGroups"
      />
    </div>

    <!-- User footer -->
    <div class="shrink-0 p-2.5 border-t border-default">
      <div v-if="collapsed" class="flex flex-col items-center gap-2">
        <NuxtLink to="/admin/account" aria-label="My account" title="My account">
          <UAvatar :src="user?.image ?? undefined" :alt="user?.name" size="sm" />
        </NuxtLink>
        <UButton variant="ghost" color="neutral" size="xs" icon="i-lucide-log-out" aria-label="Sign out" @click="signOutAndLeave()" />
      </div>
      <div v-else class="flex items-center gap-2.5 px-2 py-1.5 rounded-lg hover:bg-elevated transition-colors">
        <!-- Your profile, password, passkeys and notification settings -->
        <NuxtLink to="/admin/account" class="flex flex-1 min-w-0 items-center gap-2.5" title="My account">
          <UAvatar :src="user?.image ?? undefined" :alt="user?.name" size="sm" />
          <div class="flex-1 min-w-0">
            <p class="text-sm font-medium text-highlighted truncate">{{ user?.name }}</p>
            <p class="text-xs text-muted truncate">My account</p>
          </div>
        </NuxtLink>
        <UButton variant="ghost" color="neutral" size="xs" icon="i-lucide-log-out" aria-label="Sign out" @click="signOutAndLeave()" />
      </div>
    </div>
  </div>
</template>

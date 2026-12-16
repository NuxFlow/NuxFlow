<script setup lang="ts">
import { SITE_FEATURE_DEFINITIONS } from '#shared/lib/site-features'
const sidebarOpen = ref(false)
const sidebarCollapsed = ref(false)

// Remembered per browser. Read once mounted because the server can't see it, so a collapsed
// sidebar narrows just after the first paint rather than causing a hydration mismatch.
const SIDEBAR_COLLAPSED_KEY = 'nuxflow:admin-sidebar-collapsed'
onMounted(() => {
  try {
    sidebarCollapsed.value = localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === '1'
  }
  catch { /* Storage blocked: start expanded. */ }
})
function toggleSidebar() {
  sidebarCollapsed.value = !sidebarCollapsed.value
  try {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, sidebarCollapsed.value ? '1' : '0')
  }
  catch { /* Storage blocked: it still collapses, it just won't be remembered. */ }
}

const route = useRoute()
// Filled by AdminSidebar's fetchAdminAccess() during the same render.
const adminAccess = useAdminAccessState()
// Close mobile drawer on navigation
watch(() => route.path, () => { sidebarOpen.value = false })

// A page of a module switched off in Features, opened by address (QA GAP-013).
const offFeatureLabel = computed(() => {
  const key = switchedOffFeature(route.path, adminAccess.value)
  return key ? (SITE_FEATURE_DEFINITIONS.find(f => f.key === key)?.label ?? null) : null
})
const isSuperAdminRoute = computed(() => route.path === '/admin/super' || route.path.startsWith('/admin/super/'))
const { data: publicSite } = useNuxtData<{ name?: string; maintenanceMode?: boolean }>('nuxflow-public-site')
const siteName = computed(() => publicSite.value?.name || '')
// "Ask AI" (AdminAssistantPanel), for authors and up: each answer uses the team's AI
// allowance, which viewers (read-only) can't otherwise spend. Off in the public demo.
const assistant = useAssistantState()
const showAssistant = computed(() => roleAtLeast(adminAccess.value?.role, 'author') && !adminAccess.value?.demo && adminAccess.value?.features?.ai !== false)
const commandPaletteOpen = ref(false)
const { central, accountsLink } = useAccounts()
const twoFactorAccountUrl = computed(() => (central ? accountsLink('/account') : '/account'))

async function exitImpersonation() {
  try {
    const res = await $fetch<{ redirectUrl?: string }>('/_nuxflow/auth/exit-impersonation', { method: 'POST' })
    window.location.href = res.redirectUrl || '/admin/super/sites'
  }
  catch {
    window.location.href = '/admin/super/sites'
  }
}
</script>

<template>
  <div class="relative flex h-screen overflow-hidden bg-default text-default">
    <NuxtLoadingIndicator color="var(--ui-primary)" :height="2" />
    <a href="#admin-main" class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:px-4 focus:py-2 focus:rounded-lg focus:bg-default focus:text-highlighted focus:shadow-lg focus:ring-2 focus:ring-primary">Skip to content</a>
    <!-- Mobile backdrop -->
    <Transition
      enter-active-class="transition-opacity duration-200"
      enter-from-class="opacity-0"
      leave-active-class="transition-opacity duration-200"
      leave-to-class="opacity-0"
    >
      <div
        v-if="sidebarOpen"
        class="fixed inset-0 bg-black/50 z-30 md:hidden"
        @click="sidebarOpen = false"
      />
    </Transition>

    <!-- Desktop sidebar -->
    <aside
      class="bg-elevated/50 border-r border-default shrink-0 relative z-20 overflow-hidden transition-[width] duration-200 hidden md:block"
      :class="sidebarCollapsed ? 'w-[60px]' : 'w-64'"
    >
      <AdminSidebar
        :collapsed="sidebarCollapsed"
        @toggle-collapse="toggleSidebar"
      />
    </aside>

    <!-- Mobile sidebar drawer -->
    <Transition
      enter-active-class="transition-transform duration-200"
      enter-from-class="-translate-x-full"
      enter-to-class="translate-x-0"
      leave-active-class="transition-transform duration-200"
      leave-from-class="translate-x-0"
      leave-to-class="-translate-x-full"
    >
      <aside
        v-if="sidebarOpen"
        class="bg-default border-r border-default shadow-xl fixed inset-y-0 left-0 w-64 z-40 overflow-hidden md:hidden"
      >
        <AdminSidebar :collapsed="false" @toggle-collapse="sidebarOpen = false" />
      </aside>
    </Transition>

    <!-- Main content area -->
    <div class="flex flex-col flex-1 min-w-0 overflow-auto">
      <div
        v-if="adminAccess?.impersonating"
        class="bg-amber-500 text-amber-950 px-4 py-2 text-xs font-medium flex flex-wrap items-center justify-between gap-2"
      >
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-shield-alert" class="size-4 shrink-0" />
          <span>Impersonating <strong>{{ adminAccess.impersonatingUserEmail }}</strong> — actions are logged under your operator account.</span>
        </div>
        <UButton size="xs" color="neutral" variant="solid" @click="exitImpersonation">
          Exit impersonation
        </UButton>
      </div>
      <MaintenanceBanner v-if="publicSite?.maintenanceMode" />
      <!-- Top header -->
      <header class="bg-default/80 backdrop-blur-md border-b border-default h-16 shrink-0 px-4 md:px-6 flex items-center justify-between gap-3 sticky top-0 z-10">
        <div class="flex items-center gap-2.5 min-w-0">
          <UButton
            class="md:hidden"
            variant="ghost"
            color="neutral"
            size="sm"
            icon="i-lucide-menu"
            aria-label="Open navigation"
            @click="sidebarOpen = true"
          />
          <UBadge
            v-if="isSuperAdminRoute"
            color="warning"
            variant="subtle"
            size="sm"
            icon="i-lucide-shield"
            class="shrink-0"
          >
            Server Admin
          </UBadge>
          <span v-else-if="siteName" class="hidden sm:inline-flex items-center gap-1.5 text-xs font-medium text-muted truncate">
            <UIcon name="i-lucide-globe" class="size-3.5 shrink-0" />
            <span class="truncate max-w-48">{{ siteName }}</span>
          </span>
          <!-- Each page has its own heading; an empty one here was read out on every page. -->
          <slot name="header">
            <h1 v-if="$slots.title" class="text-sm font-semibold text-highlighted truncate">
              <slot name="title" />
            </h1>
          </slot>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <slot name="actions" />
          <UButton
            size="sm"
            variant="outline"
            color="neutral"
            icon="i-lucide-search"
            aria-label="Search admin"
            data-testid="admin-search-open"
            @click="commandPaletteOpen = true"
          >
            <span class="hidden sm:inline text-muted">Search…</span>
            <UKbd value="meta" size="sm" class="hidden md:inline-flex" />
            <UKbd value="K" size="sm" class="hidden md:inline-flex" />
          </UButton>
          <UButton
            v-if="showAssistant"
            size="sm"
            variant="soft"
            icon="i-lucide-sparkles"
            aria-label="Ask AI"
            data-testid="assistant-open"
            @click="assistant.open = true"
          >
            <span class="hidden sm:inline">Ask AI</span>
          </UButton>
          <ClientOnly>
            <AdminNotificationBell />
          </ClientOnly>
          <ClientOnly>
            <AdminThemePopover />
          </ClientOnly>
        </div>
      </header>

      <main id="admin-main" tabindex="-1" class="flex-1 p-4 md:p-6 overflow-auto bg-default focus:outline-none">
        <UAlert
          v-if="adminAccess?.demo"
          class="mb-4"
          color="info"
          variant="subtle"
          icon="i-lucide-flask-conical"
          title="You're in the live demo"
          description="Everything resets at 3 AM UTC. AI, plugins, API keys, account changes, custom HTML and email are switched off here."
        />
        <UAlert
          v-if="offFeatureLabel"
          class="mb-4"
          color="warning"
          variant="subtle"
          icon="i-lucide-toggle-left"
          :title="`${offFeatureLabel} is switched off`"
          :description="roleAtLeast(adminAccess?.role, 'admin') ? 'This page still works, but it is hidden from the menu and its parts are off on the public site. Turn it back on in Features.' : 'This page still works, but it is hidden from the menu and its parts are off on the public site. An admin can turn it back on in Features.'"
          :actions="roleAtLeast(adminAccess?.role, 'admin') ? [{ label: 'Open Features', to: '/admin/features', color: 'warning', variant: 'outline' }] : []"
          data-testid="feature-off-notice"
        />
        <UCard v-if="adminAccess?.requiresTwoFactorSetup" class="max-w-lg mx-auto mt-8" data-testid="staff-2fa-gate">
          <template #header>
            <div class="flex items-center gap-2 text-warning-600 dark:text-warning-400">
              <UIcon name="i-lucide-shield-alert" class="size-5 shrink-0" />
              <p class="text-sm font-semibold">Two-step sign-in required</p>
            </div>
          </template>
          <p class="text-sm text-gray-600 dark:text-gray-300">
            This site requires editors and administrators to have two-step sign-in (an authenticator app) or a passkey set up before using the admin panel.
          </p>
          <template #footer>
            <div class="flex justify-end">
              <UButton :to="twoFactorAccountUrl" :external="central" icon="i-lucide-shield-check">
                Set up in account settings
              </UButton>
            </div>
          </template>
        </UCard>
        <slot v-else />
      </main>
      <ClientOnly>
        <AdminCommandPalette v-model:open="commandPaletteOpen" />
        <AdminAssistantPanel v-if="showAssistant" />
      </ClientOnly>
    </div>
  </div>
</template>

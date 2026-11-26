<script setup lang="ts">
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

// "Ask AI" (AdminAssistantPanel), for authors and up: each answer uses the team's AI
// allowance, which viewers (read-only) can't otherwise spend. Off in the public demo.
const assistant = useAssistantState()
const showAssistant = computed(() => roleAtLeast(adminAccess.value?.role, 'author') && !adminAccess.value?.demo)
const commandPaletteOpen = ref(false)
</script>

<template>
  <div class="mesh-bg relative flex h-screen overflow-hidden">
    <a href="#admin-main" class="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-[100] focus:px-4 focus:py-2 focus:rounded-lg focus:bg-white focus:text-gray-900 focus:shadow-lg focus:ring-2 focus:ring-primary-500">Skip to content</a>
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
      class="glass-xl shrink-0 relative z-20 overflow-hidden transition-[width] duration-200 hidden md:block"
      :class="sidebarCollapsed ? 'w-[60px]' : 'w-64'"
      style="border-right: 1px solid var(--glass-xl-border);"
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
        class="glass-xl fixed inset-y-0 left-0 w-64 z-40 overflow-hidden md:hidden"
        style="border-right: 1px solid var(--glass-xl-border);"
      >
        <AdminSidebar :collapsed="false" @toggle-collapse="sidebarOpen = false" />
      </aside>
    </Transition>

    <!-- Main content area -->
    <div class="flex flex-col flex-1 min-w-0 overflow-auto">
      <!-- Glass header -->
      <header
        class="glass h-16 shrink-0 px-4 md:px-6 flex items-center justify-between sticky top-0 z-10"
        style="border-bottom: 1px solid var(--glass-border);"
      >
        <div class="flex items-center gap-3">
          <UButton
            class="md:hidden"
            variant="ghost"
            size="sm"
            icon="i-lucide-menu"
            aria-label="Open navigation"
            @click="sidebarOpen = true"
          />
          <!-- Each page has its own heading; an empty one here was read out on every page. -->
          <slot name="header">
            <h1 v-if="$slots.title" class="text-base font-semibold text-gray-900 dark:text-white">
              <slot name="title" />
            </h1>
          </slot>
        </div>
        <div class="flex items-center gap-3">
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
            <span class="hidden sm:inline text-gray-500 dark:text-gray-400">Search…</span>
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
            <AdminColorModeToggle />
          </ClientOnly>
        </div>
      </header>

      <main id="admin-main" tabindex="-1" class="flex-1 p-4 md:p-6 overflow-auto bg-white dark:bg-transparent focus:outline-none">
        <UAlert
          v-if="adminAccess?.demo"
          class="mb-4"
          color="info"
          variant="subtle"
          icon="i-lucide-flask-conical"
          title="You're in the live demo"
          description="Everything resets at 3 AM UTC. AI, plugins, API keys, account changes, custom HTML and email are switched off here."
        />
        <slot />
      </main>
      <ClientOnly>
        <AdminCommandPalette v-model:open="commandPaletteOpen" />
        <AdminAssistantPanel v-if="showAssistant" />
      </ClientOnly>
    </div>
  </div>
</template>

<script setup lang="ts">
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Dashboard' })

const { user } = useUserSession()

// Computed from the viewer's local clock, which is unknowable during SSR (a Worker's
// own clock/timezone has no relation to the visitor's) — computing this eagerly here
// made the server and client render different text for the same initial paint, which
// Vue reports as a hydration mismatch. Starting from a fixed, neutral greeting and
// only resolving the real one after mount means the SSR and hydration passes agree
// (both render "Hello"), and the swap to the real greeting is an ordinary reactive
// update after mount rather than a hydration diff.
const greeting = ref('Hello')
onMounted(() => {
  const hour = new Date().getHours()
  greeting.value = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening'
})

// Lazy, like the cards below: the dashboard opens at once and everything loads side by side.
const { data: stats, error: statsError } = await useFetch<{
  publishedPages: number
  mediaFiles: number
  newSubmissions: number
  users: number
}>('/api/v1/stats', { lazy: true })

const { data: homepageData } = await useFetch<{
  homepage: { id: string; title: string; hasCustomContent: boolean; updatedAt: string } | null
}>('/api/v1/homepage', { lazy: true })

const homepage = computed(() => homepageData.value?.homepage ?? null)

const { data: recentData } = useFetch<{
  items: Array<{ id: string; title: string; status: string; updatedAt: string; path?: string | null }>
}>('/api/v1/content', {
  query: { limit: 5, sort: 'updated' },
  server: false,
  lazy: true,
})
const recentItems = computed(() => recentData.value?.items ?? [])
const statusBadgeColor: Record<string, 'success' | 'neutral' | 'warning' | 'info'> = {
  published: 'success',
  draft: 'neutral',
  review: 'warning',
  scheduled: 'info',
  archived: 'neutral',
}


// Each card and quick action only for roles that can open what it links to.
const { can } = useSiteRole()
const access = useAdminAccessState()
const formsEnabled = computed(() => access.value?.features?.forms !== false)

const statCards = computed(() => [
  {
    label: 'Published',
    icon: 'i-lucide-file-text',
    value: stats.value?.publishedPages ?? 0,
    to: '/admin/content',
    minRole: 'viewer' as const,
    visible: true,
  },
  {
    label: 'Media files',
    icon: 'i-lucide-image',
    value: stats.value?.mediaFiles ?? 0,
    to: '/admin/media',
    minRole: 'viewer' as const,
    visible: true,
  },
  {
    label: 'New submissions',
    icon: 'i-lucide-inbox',
    value: stats.value?.newSubmissions ?? 0,
    to: '/admin/forms',
    minRole: 'editor' as const,
    visible: formsEnabled.value,
  },
  {
    label: 'Team members',
    icon: 'i-lucide-users',
    value: stats.value?.users ?? 0,
    to: '/admin/users',
    minRole: 'admin' as const,
    visible: true,
  },
].filter(card => card.visible && can(card.minRole)))
</script>

<template>
  <AdminPage
    :title="`${greeting}${user?.name ? `, ${user.name.split(' ')[0]}` : ''}`"
    description="Here's what's happening on your site."
    width="wide"
  >
    <UAlert v-if="statsError" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(statsError, 'Could not load the dashboard numbers')" />

    <!-- Covers file storage along with email, domain, SEO, etc. (the media library keeps
         its own storage-only AdminMediaStorageWarning). -->
    <AdminStarterInstallBanner />

    <AdminSetupChecklist />

    <AdminPlanUsageCard />

    <!-- Stat cards -->
    <div class="grid grid-cols-2 gap-4" :class="statCards.length > 2 ? 'md:grid-cols-4' : 'md:grid-cols-2'">
      <NuxtLink
        v-for="stat in statCards"
        :key="stat.label"
        :to="stat.to"
        class="block group"
      >
        <div class="bg-default border border-default rounded-xl p-4 flex items-center gap-3 cursor-pointer transition-all duration-150 hover:border-primary/40 hover:bg-elevated/40">
          <div class="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
            <UIcon :name="stat.icon" class="w-5 h-5 text-primary" />
          </div>
          <div>
            <USkeleton v-if="!stats && !statsError" class="h-6 w-10" />
            <p v-else class="text-2xl font-bold text-highlighted leading-none">{{ stat.value.toLocaleString() }}</p>
            <p class="text-xs text-muted mt-1">{{ stat.label }}</p>
          </div>
        </div>
      </NuxtLink>
    </div>

    <!-- Homepage card -->
    <div v-if="homepage">
      <h2 class="text-xs font-semibold text-muted uppercase tracking-wider mb-2.5">Homepage</h2>
      <div class="bg-default border border-default rounded-xl p-4 flex items-center justify-between gap-4">
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center shrink-0">
            <UIcon name="i-lucide-home" class="w-5 h-5 text-primary" />
          </div>
          <div class="min-w-0">
            <p class="text-sm font-medium text-highlighted truncate">{{ homepage.title }}</p>
            <p class="text-xs text-muted mt-0.5">
              <span v-if="homepage.hasCustomContent">Custom content · </span>
              <span v-else>Showing NuxFlow default template · </span>
              <a href="/" target="_blank" rel="noopener" class="text-primary hover:underline">View site ↗</a>
            </p>
          </div>
        </div>
        <div v-if="can('editor')" class="flex items-center gap-2 shrink-0">
          <UButton
            :to="`/admin/content/${homepage.id}`"
            size="xs"
            icon="i-lucide-pencil"
          >
            Edit homepage
          </UButton>
        </div>
      </div>
    </div>

    <!-- Recent content -->
    <div v-if="recentItems.length">
      <div class="flex items-center justify-between mb-2.5">
        <h2 class="text-xs font-semibold text-muted uppercase tracking-wider">Recent content</h2>
        <NuxtLink to="/admin/content" class="text-xs text-primary hover:underline">View all</NuxtLink>
      </div>
      <div class="bg-default border border-default rounded-xl divide-y divide-default">
        <NuxtLink
          v-for="item in recentItems"
          :key="item.id"
          :to="`/admin/content/${item.id}`"
          class="flex items-center justify-between gap-3 px-4 py-3 hover:bg-elevated/40 transition-colors"
        >
          <div class="min-w-0">
            <p class="text-sm font-medium text-highlighted truncate">{{ item.title || 'Untitled' }}</p>
            <p v-if="item.path" class="text-xs text-muted truncate">{{ item.path }}</p>
          </div>
          <div class="flex items-center gap-2.5 shrink-0">
            <UBadge :color="statusBadgeColor[item.status] ?? 'neutral'" variant="subtle" size="xs" class="capitalize">{{ item.status }}</UBadge>
            <span class="text-xs text-muted hidden sm:inline">{{ formatLocalDate(item.updatedAt) }}</span>
          </div>
        </NuxtLink>
      </div>
    </div>

    <!-- Quick actions -->
    <div>
      <h2 class="text-xs font-semibold text-muted uppercase tracking-wider mb-2.5">Quick actions</h2>
      <div class="flex flex-wrap gap-2.5">
        <UButton v-if="can('author')" to="/admin/content/new" icon="i-lucide-plus">New page</UButton>
        <UButton v-if="can('author')" to="/admin/media" variant="outline" color="neutral" icon="i-lucide-upload">Upload media</UButton>
        <UButton v-if="can('editor') && formsEnabled" to="/admin/forms/new/edit" variant="outline" color="neutral" icon="i-lucide-list-plus">New form</UButton>
        <UButton v-if="can('admin')" to="/admin/features" variant="outline" color="neutral" icon="i-lucide-blocks">Features</UButton>
        <UButton v-if="can('admin')" to="/admin/settings" variant="outline" color="neutral" icon="i-lucide-settings">Settings</UButton>
        <UButton to="/" target="_blank" variant="outline" color="neutral" icon="i-lucide-external-link">View site</UButton>
      </div>
    </div>
  </AdminPage>
</template>

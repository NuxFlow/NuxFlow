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

const { data: stats, error: statsError } = await useFetch<{
  publishedPages: number
  mediaFiles: number
  newSubmissions: number
  users: number
}>('/api/v1/stats')

const { data: homepageData } = await useFetch<{
  homepage: { id: string; title: string; hasCustomContent: boolean; updatedAt: string } | null
}>('/api/v1/homepage')

const homepage = computed(() => homepageData.value?.homepage ?? null)


// Each card and quick action only for roles that can open what it links to.
const { can } = useSiteRole()

const statCards = computed(() => [
  {
    label: 'Published',
    icon: 'i-lucide-file-text',
    value: stats.value?.publishedPages ?? 0,
    iconBg: 'bg-blue-500/10 dark:bg-blue-500/15',
    iconColor: 'text-blue-500',
    to: '/admin/content',
    minRole: 'viewer' as const,
  },
  {
    label: 'Media files',
    icon: 'i-lucide-image',
    value: stats.value?.mediaFiles ?? 0,
    iconBg: 'bg-purple-500/10 dark:bg-purple-500/15',
    iconColor: 'text-purple-500',
    to: '/admin/media',
    minRole: 'viewer' as const,
  },
  {
    label: 'New submissions',
    icon: 'i-lucide-inbox',
    value: stats.value?.newSubmissions ?? 0,
    iconBg: 'bg-orange-500/10 dark:bg-orange-500/15',
    iconColor: 'text-orange-500',
    to: '/admin/forms',
    minRole: 'editor' as const,
  },
  {
    label: 'Team members',
    icon: 'i-lucide-users',
    value: stats.value?.users ?? 0,
    iconBg: 'bg-green-500/10 dark:bg-green-500/15',
    iconColor: 'text-green-500',
    to: '/admin/users',
    minRole: 'admin' as const,
  },
].filter(card => can(card.minRole)))
</script>

<template>
  <div class="space-y-6">
    <!-- Greeting -->
    <div>
      <h1 class="text-2xl font-bold text-gray-900 dark:text-white">
        {{ greeting }}, {{ user?.name?.split(' ')[0] }}
      </h1>
      <p class="text-sm text-gray-500 dark:text-gray-400 mt-1">Here's what's happening on your site.</p>
    </div>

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
        class="block"
      >
        <div class="glass glass-hover rounded-2xl p-4 flex items-center gap-3 cursor-pointer transition-all duration-200 hover:-translate-y-0.5">
          <div class="w-10 h-10 rounded-xl flex items-center justify-center shrink-0" :class="stat.iconBg">
            <UIcon :name="stat.icon" class="w-5 h-5" :class="stat.iconColor" />
          </div>
          <div>
            <p class="text-2xl font-bold text-gray-900 dark:text-white leading-none">{{ stat.value.toLocaleString() }}</p>
            <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">{{ stat.label }}</p>
          </div>
        </div>
      </NuxtLink>
    </div>

    <!-- Homepage card -->
    <div v-if="homepage">
      <h2 class="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-widest mb-3">Homepage</h2>
      <div class="glass rounded-2xl p-4 flex items-center justify-between gap-4">
        <div class="flex items-center gap-3 min-w-0">
          <div class="w-10 h-10 rounded-xl bg-primary-500/10 flex items-center justify-center shrink-0">
            <UIcon name="i-lucide-home" class="w-5 h-5 text-primary-500" />
          </div>
          <div class="min-w-0">
            <p class="text-sm font-medium text-gray-900 dark:text-white truncate">{{ homepage.title }}</p>
            <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
              <span v-if="homepage.hasCustomContent">Custom content · </span>
              <span v-else>Showing NuxFlow default template · </span>
              <a href="/" target="_blank" rel="noopener" class="text-primary-500 hover:underline">View site ↗</a>
            </p>
          </div>
        </div>
        <div class="flex items-center gap-2 shrink-0">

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

    <!-- Quick actions -->
    <div>
      <h2 class="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-widest mb-3">Quick actions</h2>
      <div class="flex flex-wrap gap-3">
        <UButton v-if="can('author')" to="/admin/content/new" icon="i-lucide-plus">New page</UButton>
        <UButton v-if="can('author')" to="/admin/media" variant="outline" icon="i-lucide-upload">Upload media</UButton>
        <UButton v-if="can('editor')" to="/admin/forms/new/edit" variant="outline" icon="i-lucide-list-plus">New form</UButton>
        <UButton v-if="can('admin')" to="/admin/settings" variant="outline" icon="i-lucide-settings">Settings</UButton>
        <UButton to="/" target="_blank" variant="outline" icon="i-lucide-external-link">View site</UButton>
      </div>
    </div>
  </div>
</template>

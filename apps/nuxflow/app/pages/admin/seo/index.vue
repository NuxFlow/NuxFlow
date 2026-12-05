<script setup lang="ts">
import type { SiteSettingsResponse } from '#shared/lib/site-settings-types'
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'SEO' })

const { run, isRunning } = useAdminAction()

// Editors can reach this page for Redirects, the Audit and Bulk edit; the settings tabs write
// through PATCH /api/v1/settings, which is admin-only, so they're hidden for editors.
const access = await fetchAdminAccess()
const isAdmin = computed(() => roleAtLeast(access?.role, 'admin') || Boolean(access?.isSuperAdmin))

const allTabs = [
  { key: 'global', label: 'Global defaults', icon: 'i-lucide-globe', adminOnly: true },
  { key: 'social', label: 'Social & verification', icon: 'i-lucide-share-2', adminOnly: true },
  { key: 'ai', label: 'AI & crawlers', icon: 'i-lucide-bot', adminOnly: true },
  { key: 'indexing', label: 'Indexing', icon: 'i-lucide-radar', adminOnly: true },
  { key: 'redirects', label: 'Redirects', icon: 'i-lucide-arrow-right-left', adminOnly: false },
  { key: 'audit', label: 'Audit', icon: 'i-lucide-clipboard-check', adminOnly: false },
  { key: 'bulk', label: 'Bulk edit', icon: 'i-lucide-table-properties', adminOnly: false },
] as const
type TabKey = typeof allTabs[number]['key']

const tabs = computed(() => allTabs.filter(t => isAdmin.value || !t.adminOnly))
const route = useRoute()
const router = useRouter()
const active = ref<TabKey>(
  (tabs.value.find(t => t.key === route.query.tab)?.key ?? tabs.value[0]!.key) as TabKey,
)
watch(active, (key) => { router.replace({ query: { ...route.query, tab: key } }) })

// ── Shared settings form (provided to the settings tabs) ─────────────────────
const { data: settingsData, error: loadError, refresh: refreshSettings } = await useFetch<SiteSettingsResponse>('/api/v1/settings', {
  immediate: isAdmin.value,
})

const form = reactive<SeoSettingsForm>(emptySeoForm())
watch(settingsData, (d) => {
  if (d) Object.assign(form, seoFormFromSettings(d.settings))
}, { immediate: true })

const saving = computed(() => isRunning('save'))
async function save() {
  // The form holds defaults until the settings load — saving those would overwrite every SEO setting.
  if (loadError.value) return
  await run(async () => {
    await $fetch<Record<string, unknown>>('/api/v1/settings', { method: 'PATCH', body: { settings: seoFormToSettings(form) } })
    await refreshSettings()
  }, { successTitle: 'SEO settings saved', errorTitle: "Couldn't save settings", key: 'save' })
}

provide(SEO_FORM_KEY, {
  form,
  saving,
  save,
  siteName: computed(() => settingsData.value?.site?.name ?? ''),
  siteDomain: computed(() => settingsData.value?.site?.domain ?? ''),
})
</script>

<template>
  <AdminPage title="SEO">
    <UAlert v-if="loadError" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(loadError, 'Could not load the SEO settings — reload the page before saving')" />

    <AdminSectionTabs v-model="active" :tabs="tabs">
      <AdminSeoGlobalTab v-if="active === 'global' && isAdmin" />
      <AdminSeoSocialTab v-else-if="active === 'social' && isAdmin" />
      <AdminSeoAiTab v-else-if="active === 'ai' && isAdmin" />
      <AdminSeoIndexingTab v-else-if="active === 'indexing' && isAdmin" />
      <AdminSeoRedirectsTab v-else-if="active === 'redirects'" />
      <AdminSeoAuditTab v-else-if="active === 'audit'" />
      <AdminSeoBulkEditTab v-else-if="active === 'bulk'" />
    </AdminSectionTabs>
  </AdminPage>
</template>

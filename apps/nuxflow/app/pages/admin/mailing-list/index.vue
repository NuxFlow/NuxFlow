<script setup lang="ts">
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Mailing list' })

const tabs = [
  { key: 'subscribers', label: 'Subscribers', icon: 'i-lucide-users' },
  { key: 'signup', label: 'Signup popup', icon: 'i-lucide-panel-bottom-open' },
] as const
type TabKey = typeof tabs[number]['key']

const route = useRoute()
const router = useRouter()
const active = ref<TabKey>((tabs.find(t => t.key === route.query.tab)?.key ?? 'subscribers') as TabKey)
watch(active, (key) => { router.replace({ query: { ...route.query, tab: key } }) })
</script>

<template>
  <AdminPage
    title="Mailing list"
    description="People who signed up for email from this site, through the signup popup or a Signup box block on a page."
  >
    <AdminSectionTabs v-model="active" :tabs="tabs">
      <AdminMailingListSubscribers v-if="active === 'subscribers'" />
      <AdminMailingListSignupSettings v-else />
    </AdminSectionTabs>
  </AdminPage>
</template>

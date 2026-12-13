<script setup lang="ts">
import type { ChatbotStatusResponse } from '#shared/lib/chatbot'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Chatbot' })

const tabs = [
  { key: 'settings', label: 'Settings', icon: 'i-lucide-sliders-horizontal' },
  { key: 'knowledge', label: 'Knowledge', icon: 'i-lucide-book-open' },
  { key: 'try', label: 'Try it', icon: 'i-lucide-message-square-text' },
  { key: 'conversations', label: 'Conversations', icon: 'i-lucide-messages-square' },
  { key: 'insights', label: 'Insights', icon: 'i-lucide-chart-no-axes-column' },
] as const
type TabKey = typeof tabs[number]['key']

const route = useRoute()
const router = useRouter()
const active = ref<TabKey>((tabs.find(t => t.key === route.query.tab)?.key ?? 'settings') as TabKey)
watch(active, (key) => { router.replace({ query: { ...route.query, tab: key } }) })

const { data: status, refresh, error } = useFetch<ChatbotStatusResponse>('/_nuxflow/chatbot', {
  query: { view: 'status' },
  server: false,
})
</script>

<template>
  <AdminPage
    title="Chatbot"
    description="A chat bubble on your site that answers visitors' questions from your own pages, opening hours and the answers you give it here — and takes their details when the team should get back to them."
  >
    <UAlert v-if="error" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(error, 'Could not load the chatbot settings — reload the page before saving')" />
    <UAlert
      v-else-if="status && !status.planIncluded"
      color="warning"
      variant="soft"
      icon="i-lucide-lock"
      title="Not included in your plan"
      description="Your hosting plan doesn't include the chatbot. Ask your host about a plan that does."
    />
    <UAlert
      v-else-if="status && !status.aiAvailable"
      color="warning"
      variant="soft"
      icon="i-lucide-triangle-alert"
      title="No AI available"
      description="The chatbot needs AI to answer. Choose a provider in Settings → AI (Workers AI needs the [ai] binding in wrangler.toml)."
    />

    <!-- The status call can take a few seconds (it counts what the bot has learned): say so
         rather than show an empty page (QA GAP-017). -->
    <div v-if="!status && !error" class="flex items-center gap-2 py-10 text-sm text-muted" data-testid="chatbot-loading">
      <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
      Loading the chatbot settings…
    </div>
    <AdminSectionTabs v-else-if="status" v-model="active" :tabs="tabs">
      <AdminChatbotSettings v-if="active === 'settings'" :status="status" @saved="refresh()" />
      <AdminChatbotKnowledge v-else-if="active === 'knowledge'" :status="status" @changed="refresh()" />
      <AdminChatbotTryIt v-else-if="active === 'try'" :status="status" />
      <AdminChatbotInsights v-else-if="active === 'insights'" />
      <AdminChatbotConversations v-else />
    </AdminSectionTabs>
  </AdminPage>
</template>

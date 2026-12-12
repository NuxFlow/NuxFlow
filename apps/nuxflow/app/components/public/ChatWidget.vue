<script setup lang="ts">
import type { PublicSite } from '#shared/lib/public-site-types'
import { chatbotShownOn } from '#shared/lib/chatbot'

// The website chatbot's floating bubble (Admin → Chatbot). Rendered inside <ClientOnly> by
// layouts/default.vue, so cached page HTML never contains it. The conversation itself is
// PublicChatPanel. Hidden on a page that has the Chat block, which shows the same chat inline.

const { data: site } = usePublicSite()
const route = useRoute()
const bot = computed(() => site.value?.chatbot ?? null)
const inlineChats = useInlineChatCount()
const shown = computed(() => !!bot.value && inlineChats.value === 0 && chatbotShownOn(route.path, bot.value.excludePaths))

const open = ref(false)
const button = useTemplateRef<{ $el?: HTMLElement }>('button')
// Closing (Escape, the panel's ×) puts focus back on the bubble, so keyboard users aren't
// left at the top of the page (QA GAP-017).
watch(open, (now, before) => {
  if (before && !now) nextTick(() => button.value?.$el?.focus?.({ preventScroll: true }))
})
const panelId = useId()

function onEscape(e: KeyboardEvent) {
  if (e.key === 'Escape' && open.value) open.value = false
}
onMounted(() => window.addEventListener('keydown', onEscape))
onBeforeUnmount(() => window.removeEventListener('keydown', onEscape))
</script>

<template>
  <!-- Open, it sits above the sticky site header (z-50): on a short window the header
       covered the panel's name bar with its restart and close buttons (QA BUG-032). -->
  <div v-if="shown && bot" class="nuxflow-chat fixed bottom-4 right-4 flex flex-col items-end gap-3 print:hidden" :class="open ? 'z-[60]' : 'z-40'">
    <PublicChatPanel v-if="open" :id="panelId" role="dialog" :aria-label="bot.name" @close="open = false" />
    <UButton
      ref="button"
      size="xl"
      class="nuxflow-chat-button rounded-full shadow-lg"
      :icon="open ? 'i-lucide-x' : 'i-lucide-message-circle'"
      :aria-label="open ? 'Close the chat' : `Chat with ${bot.name}`"
      :aria-expanded="open"
      :aria-controls="panelId"
      @click="open = !open"
    />
  </div>
</template>

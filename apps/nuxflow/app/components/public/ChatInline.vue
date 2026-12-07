<script setup lang="ts">
// The Chat Canvas block's conversation (CanvasHost.chatPanel): the website chatbot in the
// page instead of the floating bubble, which hides while this is mounted.
defineProps<{
  title?: string
  intro?: string
  heading?: string
  containerStyle?: Record<string, string | undefined>
}>()

const { data: site } = usePublicSite()
const bot = computed(() => site.value?.chatbot ?? null)

const inlineChats = useInlineChatCount()
onMounted(() => { inlineChats.value++ })
onBeforeUnmount(() => { inlineChats.value = Math.max(0, inlineChats.value - 1) })
</script>

<template>
  <ClientOnly>
    <section v-if="bot" class="canvas-chat" :style="containerStyle">
      <div class="mx-auto max-w-2xl">
        <h2 v-if="title" class="mb-2 text-center text-3xl font-bold">{{ title }}</h2>
        <p v-if="intro" class="mb-6 text-center opacity-80 whitespace-pre-line">{{ intro }}</p>
        <PublicChatPanel inline :heading="heading" />
      </div>
    </section>
  </ClientOnly>
</template>

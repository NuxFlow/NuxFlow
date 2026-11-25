<script setup lang="ts">
const { t } = usePublicText()
const props = defineProps<{ title: string }>()

const route = useRoute()
const copied = ref(false)
const canNativeShare = ref(false)

onMounted(() => {
  canNativeShare.value = typeof navigator !== 'undefined' && typeof navigator.share === 'function'
})

const pageUrl = computed(() => {
  if (import.meta.server) return ''
  return `${window.location.origin}${route.path}`
})

const twitterUrl = computed(() =>
  `https://twitter.com/intent/tweet?text=${encodeURIComponent(props.title)}&url=${encodeURIComponent(pageUrl.value)}`,
)

const linkedInUrl = computed(() =>
  `https://www.linkedin.com/sharing/share-offsite/?url=${encodeURIComponent(pageUrl.value)}`,
)

const facebookUrl = computed(() =>
  `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(pageUrl.value)}`,
)

const whatsappUrl = computed(() =>
  `https://wa.me/?text=${encodeURIComponent(`${props.title} ${pageUrl.value}`)}`,
)

const emailUrl = computed(() =>
  `mailto:?subject=${encodeURIComponent(props.title)}&body=${encodeURIComponent(pageUrl.value)}`,
)

async function nativeShare() {
  try {
    await navigator.share({ title: props.title, url: pageUrl.value })
  }
  catch { /* user cancelled or share sheet unavailable */ }
}

async function copyLink() {
  try {
    await navigator.clipboard.writeText(pageUrl.value)
    copied.value = true
    setTimeout(() => { copied.value = false }, 2000)
  }
  catch { /* clipboard API unavailable on insecure origins */ }
}
</script>

<template>
  <ClientOnly>
    <div class="flex items-center gap-2 flex-wrap">
      <span class="text-sm text-gray-500 mr-1">{{ t('share') }}</span>
      <UButton
        v-if="canNativeShare"
        variant="outline"
        size="sm"
        icon="i-lucide-share-2"
        :label="t('share')"
        @click="nativeShare"
      />
      <UButton
        :to="twitterUrl"
        target="_blank"
        rel="noopener noreferrer"
        variant="outline"
        size="sm"
        icon="i-lucide-twitter"
        label="X"
        external
      />
      <UButton
        :to="linkedInUrl"
        target="_blank"
        rel="noopener noreferrer"
        variant="outline"
        size="sm"
        icon="i-lucide-linkedin"
        label="LinkedIn"
        external
      />
      <UButton
        :to="facebookUrl"
        target="_blank"
        rel="noopener noreferrer"
        variant="outline"
        size="sm"
        icon="i-lucide-facebook"
        label="Facebook"
        external
      />
      <UButton
        :to="whatsappUrl"
        target="_blank"
        rel="noopener noreferrer"
        variant="outline"
        size="sm"
        icon="i-lucide-message-circle"
        label="WhatsApp"
        external
      />
      <UButton
        :to="emailUrl"
        variant="outline"
        size="sm"
        icon="i-lucide-mail"
        label="Email"
        external
      />
      <UButton
        variant="outline"
        size="sm"
        :icon="copied ? 'i-lucide-check' : 'i-lucide-link'"
        :label="copied ? t('copied') : t('copyLink')"
        @click="copyLink"
      />
    </div>
  </ClientOnly>
</template>

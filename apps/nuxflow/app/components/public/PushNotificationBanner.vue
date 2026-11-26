<script setup lang="ts">
const { isSupported, isSubscribed, isLoading, error: pushError, subscribe, refreshStatus } = usePushNotifications()

// Cookie persists the "maybe later" dismissal for 30 days
const dismissed = useCookie('nuxflow_push_dismissed', { maxAge: 60 * 60 * 24 * 30 })
const vapidConfigured = ref(false)
const show = ref(false)
const iosNeedsInstall = ref(false)

function isIosSafariOutsideStandalone(): boolean {
  if (!import.meta.client) return false
  const ua = navigator.userAgent
  const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
  const isStandalone = window.matchMedia?.('(display-mode: standalone)').matches || (navigator as unknown as { standalone?: boolean }).standalone === true
  return isIos && !isStandalone
}

onMounted(async () => {
  if (dismissed.value) return
  const iosPrompt = isIosSafariOutsideStandalone() && !isSupported.value
  if (!isSupported.value && !iosPrompt) return

  // Only show if VAPID is configured on this site
  try {
    const { publicKey } = await $fetch<{ publicKey: string | null }>('/api/v1/push/vapid-public-key')
    if (!publicKey) return
    vapidConfigured.value = true
  } catch { return }

  if (iosPrompt) {
    iosNeedsInstall.value = true
    show.value = true
    return
  }

  await refreshStatus()
  if (!isSubscribed.value) show.value = true
})

async function allow() {
  const ok = await subscribe()
  if (ok) show.value = false
}

function dismiss() {
  dismissed.value = '1'
  show.value = false
}
</script>

<template>
  <Transition
    enter-active-class="transition-transform duration-300"
    enter-from-class="translate-y-full"
    leave-active-class="transition-transform duration-300"
    leave-to-class="translate-y-full"
  >
    <div
      v-if="show"
      data-nuxflow-bottom-bar
      class="fixed bottom-0 left-0 right-0 z-50 p-4 bg-white dark:bg-gray-900 border-t border-gray-200 dark:border-gray-700 shadow-lg"
    >
      <div class="max-w-4xl mx-auto flex items-center gap-4 flex-wrap">
        <UIcon name="i-lucide-bell" class="w-5 h-5 text-primary-500 shrink-0" />
        <p v-if="iosNeedsInstall" class="flex-1 text-sm text-gray-600 dark:text-gray-400 min-w-0">
          To get notifications on iPhone or iPad, tap <strong>Share → Add to Home Screen</strong>, then open this site from your Home Screen.
        </p>
        <p v-else class="flex-1 text-sm text-gray-600 dark:text-gray-400 min-w-0">
          Stay up to date — enable browser notifications to get alerts when new content is published.
          <span v-if="pushError" class="block text-red-500 mt-1">{{ pushError }}</span>
        </p>
        <div class="flex gap-2 shrink-0">
          <UButton size="sm" variant="outline" :disabled="isLoading" @click="dismiss">{{ iosNeedsInstall ? 'Got it' : 'Maybe later' }}</UButton>
          <UButton v-if="!iosNeedsInstall" size="sm" :loading="isLoading" @click="allow">Allow notifications</UButton>
        </div>
      </div>
    </div>
  </Transition>
</template>

<script setup lang="ts">
interface BellNotification {
  id: string
  readAt: string | null
  title: string
  body: string
  createdAt: string
  data?: { url?: string } | null
}

const { data, refresh } = await useFetch<{ notifications?: BellNotification[]; unreadCount?: number }>('/api/v1/notifications', { server: false })
const notifications = computed(() => data.value?.notifications ?? [])
const unread = computed(() => data.value?.unreadCount ?? notifications.value.filter(n => !n.readAt).length)
const open = ref(false)
const { run, isRunning } = useAdminAction()

// New notifications arrive while the admin stays open (the layout never remounts): check
// every minute while the tab is visible, when it comes back into view, and on each page.
let timer: ReturnType<typeof setInterval> | undefined
function onVisible() {
  if (document.visibilityState === 'visible') refresh()
}
onMounted(() => {
  timer = setInterval(() => { if (document.visibilityState === 'visible') refresh() }, 60_000)
  document.addEventListener('visibilitychange', onVisible)
})
onBeforeUnmount(() => {
  clearInterval(timer)
  document.removeEventListener('visibilitychange', onVisible)
})
const route = useRoute()
watch(() => route.path, () => refresh())

async function openNotification(notif: BellNotification) {
  if (!notif.readAt) {
    await run(async () => {
      await $fetch<{ success: boolean }>(`/api/v1/notifications/${notif.id}/read`, { method: 'POST' })
      await refresh()
    }, { errorTitle: "Couldn't mark it as read" })
  }
  // Only site-relative links — data.url is written server-side, but never navigate off-site from it.
  const url = notif.data?.url
  if (url && url.startsWith('/') && !url.startsWith('//')) {
    open.value = false
    await navigateTo(url)
  }
}

async function markAllRead() {
  await run(async () => {
    await $fetch<{ success: boolean }>('/api/v1/notifications/all/read', { method: 'POST' })
    await refresh()
    open.value = false
  }, { errorTitle: "Couldn't mark them as read", key: 'all' })
}

const bellLabel = computed(() => unread.value ? `Notifications, ${unread.value} unread` : 'Notifications')
</script>

<template>
  <UPopover v-model:open="open" :content="{ align: 'end', sideOffset: 8 }">
    <UButton variant="ghost" size="sm" :aria-label="bellLabel">
      <div class="relative">
        <UIcon name="i-lucide-bell" class="w-5 h-5" />
        <span
          v-if="unread > 0"
          class="absolute -top-1 -right-1 w-4 h-4 bg-primary-500 text-white text-[10px] font-bold rounded-full flex items-center justify-center"
          aria-hidden="true"
        >
          {{ unread > 9 ? '9+' : unread }}
        </span>
      </div>
    </UButton>

    <template #content>
      <div class="w-80 max-w-[calc(100vw-2rem)]">
        <div class="px-4 py-3 border-b border-gray-100 dark:border-gray-800 flex items-center justify-between">
          <p class="text-sm font-semibold">Notifications</p>
          <UButton v-if="unread" variant="ghost" size="xs" :loading="isRunning('all')" @click="markAllRead">Mark all read</UButton>
        </div>
        <div class="divide-y divide-gray-100 dark:divide-gray-800 max-h-96 overflow-y-auto">
          <button
            v-for="notif in notifications"
            :key="notif.id"
            type="button"
            class="w-full text-left px-4 py-3 flex gap-3 hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors"
            :class="!notif.readAt ? 'bg-primary-50 dark:bg-primary-950' : ''"
            @click="openNotification(notif)"
          >
            <span v-if="!notif.readAt" class="mt-1.5 w-2 h-2 shrink-0 rounded-full bg-primary-500" aria-label="Unread" />
            <span class="flex-1 min-w-0">
              <span class="block text-sm font-medium text-gray-900 dark:text-white truncate">{{ notif.title }}</span>
              <span class="block text-xs text-gray-500 mt-0.5 line-clamp-2">{{ notif.body }}</span>
              <span class="block text-[11px] text-gray-400 mt-1">{{ formatLocalDateTime(notif.createdAt) }}</span>
            </span>
          </button>
          <div v-if="!notifications.length" class="px-4 py-8 text-center text-sm text-gray-400">
            No notifications
          </div>
        </div>
      </div>
    </template>
  </UPopover>
</template>

<script setup lang="ts">
// The signed-in person's notifications on this site, on their account page. The team also
// has the bell in the admin header; members (who never see the admin) only have this, so
// what's sent to them in-app (payment confirmations, replies…) is readable somewhere.
// Hidden until there's something to show.

interface AccountNotification {
  id: string
  readAt: string | null
  title: string
  body: string
  createdAt: string
  data?: { url?: string } | null
}

const { run, isRunning } = useAdminAction()
const { data, refresh } = await useFetch<{ notifications?: AccountNotification[]; unreadCount?: number }>('/api/v1/notifications', { server: false })
const notifications = computed(() => data.value?.notifications ?? [])
const unread = computed(() => data.value?.unreadCount ?? 0)

function safeUrl(n: AccountNotification): string | null {
  const url = n.data?.url
  return url && url.startsWith('/') && !url.startsWith('//') ? url : null
}

async function open(n: AccountNotification) {
  if (!n.readAt) {
    await run(async () => {
      await $fetch<{ success: boolean }>(`/api/v1/notifications/${n.id}/read`, { method: 'POST' })
      await refresh()
    }, { errorTitle: "Couldn't mark it as read" })
  }
  const url = safeUrl(n)
  if (url) await navigateTo(url)
}

async function markAllRead() {
  await run(async () => {
    await $fetch<{ success: boolean }>('/api/v1/notifications/all/read', { method: 'POST' })
    await refresh()
  }, { errorTitle: "Couldn't mark them as read", key: 'all' })
}
</script>

<template>
  <UCard v-if="notifications.length">
    <template #header>
      <div class="flex items-center justify-between gap-2">
        <p class="text-sm font-semibold text-gray-900 dark:text-white">
          Notifications
          <span v-if="unread" class="ml-1 text-xs font-normal text-gray-500">({{ unread }} unread)</span>
        </p>
        <UButton v-if="unread" size="xs" variant="ghost" :loading="isRunning('all')" @click="markAllRead">Mark all read</UButton>
      </div>
    </template>
    <ul class="divide-y divide-gray-100 dark:divide-gray-800 -my-2">
      <li v-for="n in notifications.slice(0, 20)" :key="n.id">
        <button
          type="button"
          class="w-full text-left py-2 flex items-start gap-2"
          :class="{ 'cursor-default': !safeUrl(n) && n.readAt }"
          @click="open(n)"
        >
          <span v-if="!n.readAt" class="mt-1.5 w-2 h-2 shrink-0 rounded-full bg-primary-500" aria-label="Unread" />
          <span v-else class="mt-1.5 w-2 h-2 shrink-0" />
          <span class="min-w-0">
            <span class="block text-sm font-medium text-gray-900 dark:text-white">{{ n.title }}</span>
            <span class="block text-xs text-gray-500 dark:text-gray-400">{{ n.body }}</span>
            <span class="block text-[11px] text-gray-400 mt-0.5">{{ formatLocalDateTime(n.createdAt) }}</span>
          </span>
        </button>
      </li>
    </ul>
  </UCard>
</template>

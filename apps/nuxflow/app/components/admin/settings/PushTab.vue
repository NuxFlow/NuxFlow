<script setup lang="ts">
import type { PushState } from '~/types/admin-settings'

const push = defineModel<PushState>('push', { required: true })
defineProps<{
  saving: boolean
  onSave: () => Promise<void>
}>()

const toast = useToast()
const pushSubscriberCount = ref(0)
const pushMemberCount = ref(0)
const pushVisitorCount = ref(0)
const { loading: generatingVapid, run: runGenerateVapid } = useAdminAction()
const { loading: sendingTestPush, run: runTestPush } = useAdminAction()
const { loading: broadcasting, run: runBroadcast } = useAdminAction()
const broadcastTitle = ref('')
const broadcastBody = ref('')
const broadcastUrl = ref('')

const { confirm } = useConfirm()

async function generateVapidKeys() {
  // New keys end every existing subscription: each browser has to allow notifications again.
  if (push.value.vapidPublicKey) {
    const ok = await confirm({
      title: 'Regenerate the push keys?',
      description: 'Everyone who turned on notifications for this site stops getting them until they turn them on again. Only do this if the keys were exposed.',
      confirmLabel: 'Regenerate',
    })
    if (!ok) return
  }
  const result = await runGenerateVapid(
    () => $fetch<{ publicKey: string }>('/api/v1/push/vapid-keys', { method: 'POST' }),
    { successTitle: 'VAPID keys generated', errorTitle: "Couldn't generate VAPID keys" },
  )
  if (result) push.value.vapidPublicKey = result.publicKey
}

async function sendTestPush() {
  await runTestPush(() => $fetch<Record<string, unknown>>('/api/v1/push/test', { method: 'POST' }), {
    successTitle: 'Test notification sent',
    errorTitle: "Couldn't send test notification",
  })
}

async function sendBroadcast() {
  if (!broadcastTitle.value || !broadcastBody.value) return
  const result = await runBroadcast(async () => {
    let total = 0
    let delivered = 0
    let cursor: string | null = null
    // Loop across bounded server batches for very large subscriber lists.
    interface BroadcastBatchResponse {
      total: number
      delivered: number
      hasMore?: boolean
      nextCursor?: string | null
    }
    for (let page = 0; page < 50; page++) {
      const res: BroadcastBatchResponse = await $fetch<BroadcastBatchResponse>('/api/v1/push/broadcast', {
        method: 'POST',
        body: {
          title: broadcastTitle.value,
          body: broadcastBody.value,
          url: broadcastUrl.value || undefined,
          ...(cursor ? { cursor } : {}),
        },
      })
      total += res.total
      delivered += res.delivered
      if (!res.hasMore || !res.nextCursor) break
      cursor = res.nextCursor
    }
    return { total, delivered }
  }, { errorTitle: "Couldn't send broadcast" })
  if (result) {
    toast.add(result.total === 0
      ? { title: 'Nobody to send to yet', description: 'No browsers are subscribed to notifications on this site.', color: 'warning' }
      : { title: 'Notification broadcast sent', description: `Delivered to ${result.delivered} of ${result.total} subscribed browser${result.total === 1 ? '' : 's'}.`, color: 'success' })
    fetchPushSubscriberCount()
    broadcastTitle.value = ''
    broadcastBody.value = ''
    broadcastUrl.value = ''
  }
}

async function fetchPushSubscriberCount() {
  try {
    const res = await $fetch<{ count: number; memberCount?: number; visitorCount?: number }>('/api/v1/push/subscribers')
    pushSubscriberCount.value = res.count
    pushMemberCount.value = res.memberCount ?? res.count
    pushVisitorCount.value = res.visitorCount ?? 0
  } catch { /* ignore */ }
}

onMounted(() => fetchPushSubscriberCount())
</script>

<template>
  <!-- VAPID keys -->
  <UCard>
    <template #header>
      <div class="flex items-center justify-between">
        <p class="text-sm font-semibold text-gray-900 dark:text-white">VAPID keys</p>
        <UBadge v-if="push.vapidPublicKey" color="success" variant="soft">Configured</UBadge>
        <UBadge v-else color="neutral" variant="soft">Not configured</UBadge>
      </div>
    </template>
    <div class="space-y-4">
      <p class="text-sm text-gray-500 dark:text-gray-400">
        VAPID keys authenticate your server with browser push services. Generate once and leave them — regenerating invalidates all existing subscriber subscriptions.
      </p>
      <div v-if="push.vapidPublicKey" class="space-y-2">
        <p class="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wide">Public key</p>
        <p class="text-xs font-mono break-all bg-gray-50 dark:bg-gray-800 rounded-lg p-2 text-gray-700 dark:text-gray-300 select-all">{{ push.vapidPublicKey }}</p>
        <p class="text-xs text-gray-400">
          {{ pushSubscriberCount }} active subscriber{{ pushSubscriberCount !== 1 ? 's' : '' }}
          <span v-if="pushVisitorCount > 0"> ({{ pushMemberCount }} signed-in, {{ pushVisitorCount }} visitor{{ pushVisitorCount !== 1 ? 's' : '' }})</span>
        </p>
      </div>
      <div class="flex gap-2">
        <UButton
          v-if="!push.vapidPublicKey"
          icon="i-lucide-key"
          :loading="generatingVapid"
          @click="generateVapidKeys"
        >
          Generate keys
        </UButton>
        <UButton
          v-else
          icon="i-lucide-refresh-cw"
          variant="outline"
          color="error"
          :loading="generatingVapid"
          @click="generateVapidKeys"
        >
          Regenerate keys
        </UButton>
      </div>
    </div>
  </UCard>

  <!-- Event toggles -->
  <UCard>
    <template #header>
      <p class="text-sm font-semibold text-gray-900 dark:text-white">Notification events</p>
    </template>
    <div class="space-y-5">
      <div class="flex items-start justify-between gap-4">
        <div>
          <p class="text-sm font-medium text-gray-900 dark:text-white">New content published</p>
          <p class="text-xs text-gray-400 mt-0.5">Broadcast to all subscribers when a public content item goes live — including scheduled posts. Members-only and private items are never announced.</p>
        </div>
        <USwitch v-model="push.eventsContentPublished" :disabled="!push.vapidPublicKey" />
      </div>
      <USeparator />
      <div class="flex items-start justify-between gap-4">
        <div>
          <p class="text-sm font-medium text-gray-900 dark:text-white">Payment confirmation</p>
          <p class="text-xs text-gray-400 mt-0.5">Notify the member when their subscription is activated.</p>
        </div>
        <USwitch v-model="push.eventsPaymentConfirmation" :disabled="!push.vapidPublicKey" />
      </div>
      <USeparator />
      <div class="flex items-start justify-between gap-4">
        <div>
          <p class="text-sm font-medium text-gray-900 dark:text-white">Form submission confirmation</p>
          <p class="text-xs text-gray-400 mt-0.5">Notify the logged-in member after they submit a contact form.</p>
        </div>
        <USwitch v-model="push.eventsFormSubmission" :disabled="!push.vapidPublicKey" />
      </div>
    </div>
    <template #footer>
      <div class="flex justify-end">
        <UButton :loading="saving" :disabled="!push.vapidPublicKey" @click="onSave">Save changes</UButton>
      </div>
    </template>
  </UCard>

  <!-- Test and manual broadcast -->
  <UCard>
    <template #header>
      <p class="text-sm font-semibold text-gray-900 dark:text-white">Send notification</p>
    </template>
    <div class="space-y-4">
      <div class="flex items-center justify-between gap-4">
        <div>
          <p class="text-sm font-medium text-gray-900 dark:text-white">Test push</p>
          <p class="text-xs text-gray-400 mt-0.5">Sends a test notification to your own browsers. Turn on push notifications under My account first.</p>
        </div>
        <UButton
          variant="outline"
          icon="i-lucide-send"
          size="sm"
          :loading="sendingTestPush"
          :disabled="!push.vapidPublicKey"
          @click="sendTestPush"
        >
          Send test
        </UButton>
      </div>

      <USeparator />

      <p class="text-sm font-medium text-gray-900 dark:text-white">Broadcast to all subscribers</p>
      <UFormField label="Title">
        <UInput v-model="broadcastTitle" placeholder="Notification title" :disabled="!push.vapidPublicKey" />
      </UFormField>
      <UFormField label="Message">
        <UTextarea v-model="broadcastBody" class="w-full" placeholder="Notification body text" :disabled="!push.vapidPublicKey" />
      </UFormField>
      <UFormField label="Link (optional)" hint="A page on this site, e.g. /blog/my-post, or a full URL">
        <UInput v-model="broadcastUrl" placeholder="/blog/my-post" :disabled="!push.vapidPublicKey" />
      </UFormField>
      <div class="flex justify-end">
        <UButton
          icon="i-lucide-megaphone"
          :loading="broadcasting"
          :disabled="!push.vapidPublicKey || !broadcastTitle || !broadcastBody"
          @click="sendBroadcast"
        >
          Broadcast
        </UButton>
      </div>
    </div>
  </UCard>
</template>

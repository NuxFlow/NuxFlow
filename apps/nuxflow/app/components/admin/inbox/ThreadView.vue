<script setup lang="ts">
import type { InboxThreadMessage, InboxThreadResponse } from '#shared/lib/inbox-types'

const props = defineProps<{ messageId: string; canDelete: boolean }>()
const emit = defineEmits<{ changed: []; deleted: [] }>()

const { run, isRunning } = useAdminAction()
const { confirm } = useConfirm()

// Plain string-typed URLs: /api/v1/inbox/:id has sibling routes under an [id]/ folder, the
// pattern that collapses Nitro's typed $fetch method inference (see CLAUDE.md).
const messageUrl = computed<string>(() => `/api/v1/inbox/${props.messageId}`)
const { data, pending, refresh } = await useFetch<InboxThreadResponse>(messageUrl, { watch: [messageUrl] })

const reply = ref('')
const includeQuote = ref(true)
const sending = computed(() => isRunning('send'))
const suggesting = computed(() => isRunning('suggest'))
const busy = computed(() => isRunning('message'))

// Copying others in (server/api/v1/inbox/[id]/reply.post.ts caps it: Reply all plus at
// most three typed addresses, ten people in all — a reply must never become a mail-out).
const MAX_TYPED_CC = 3
const replyAll = ref(false)
const ccText = ref('')
const typedCc = computed(() => ccText.value.split(/[\s,;]+/).map(a => a.trim()).filter(Boolean))
const ccProblem = computed(() => {
  if (typedCc.value.length > MAX_TYPED_CC) return `Copy in at most ${MAX_TYPED_CC} more people here.`
  const bad = typedCc.value.find(a => !/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(a))
  return bad ? `"${bad}" isn't an email address.` : ''
})

watch(() => props.messageId, () => {
  reply.value = ''
  replyAll.value = false
  ccText.value = ''
})

const latestInbound = computed(() => [...(data.value?.thread ?? [])].reverse().find(m => m.direction === 'inbound'))

function sender(m: InboxThreadMessage): string {
  if (m.direction === 'outbound') return m.sentByName ? `${m.sentByName} (${m.fromAddress})` : m.fromAddress
  return m.fromName ? `${m.fromName} <${m.fromAddress}>` : m.fromAddress
}

function authWarning(m: InboxThreadMessage): string | null {
  const a = m.auth
  if (m.direction !== 'inbound' || !a) return null
  if (a.dmarc === 'fail' || (a.spf === 'fail' && a.dkim !== 'pass')) return 'This message failed sender verification — the From address may be forged.'
  return null
}

async function setStatus(status: InboxThreadMessage['status']) {
  const url: string = messageUrl.value
  await run(async () => {
    await $fetch<unknown>(url, { method: 'PATCH', body: { status } })
    await refresh()
    emit('changed')
  }, { errorTitle: "Couldn't update message", key: 'message' })
}

// Corrects the AI's sorting by hand, on the message that's open (its full row is in the thread).
const openMessage = computed(() => data.value?.thread.find(m => m.id === data.value?.message.id) ?? null)
const CATEGORY_ITEMS = [
  { label: 'Lead', value: 'lead' },
  { label: 'Support', value: 'support' },
  { label: 'Other', value: 'other' },
  { label: 'Spam', value: 'spam' },
]
async function setCategory(category: string) {
  const url: string = messageUrl.value
  await run(async () => {
    await $fetch<unknown>(url, { method: 'PATCH', body: { category } })
    await refresh()
    emit('changed')
  }, { errorTitle: "Couldn't change the category", key: 'message' })
}

async function remove() {
  const ok = await confirm({
    title: 'Delete this message permanently?',
    description: 'The message and its attachments are removed. Other messages in the conversation are kept.',
    confirmLabel: 'Delete',
  })
  if (!ok) return
  const url: string = messageUrl.value
  await run(async () => {
    await $fetch<unknown>(url, { method: 'DELETE' })
    emit('deleted')
  }, { errorTitle: "Couldn't delete message", key: 'message' })
}

async function suggestReply() {
  const url: string = `${messageUrl.value}/suggest-reply`
  const res = await run(() => $fetch<{ suggestion: string }>(url, { method: 'POST' }), { errorTitle: "Couldn't draft a reply", key: 'suggest' })
  if (res) reply.value = res.suggestion
}

async function sendReply() {
  if (!reply.value.trim() || !latestInbound.value) return
  const url: string = `/api/v1/inbox/${latestInbound.value.id}/reply`
  await run(async () => {
    await $fetch<{ id: string }>(url, { method: 'POST', body: { body: reply.value, quote: includeQuote.value, replyAll: replyAll.value, cc: typedCc.value } })
    reply.value = ''
    replyAll.value = false
    ccText.value = ''
    await refresh()
    emit('changed')
  }, { successTitle: 'Reply sent', errorTitle: "Couldn't send reply", key: 'send' })
}
</script>

<template>
  <div v-if="pending && !data" class="flex justify-center py-12">
    <UIcon name="i-lucide-loader-2" class="w-6 h-6 animate-spin text-gray-400" />
  </div>

  <div v-else-if="data" class="space-y-4">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <h2 class="text-lg font-semibold text-gray-900 dark:text-white break-words min-w-0">{{ data.message.subject || '(no subject)' }}</h2>
      <div class="flex flex-wrap gap-1">
        <UButton v-if="data.message.status !== 'archived'" size="xs" variant="soft" icon="i-lucide-archive" :loading="busy" @click="setStatus('archived')">Archive</UButton>
        <UButton v-else size="xs" variant="soft" icon="i-lucide-inbox" :loading="busy" @click="setStatus('read')">Move to inbox</UButton>
        <UButton v-if="data.message.status !== 'spam'" size="xs" color="warning" variant="soft" icon="i-lucide-shield-x" :loading="busy" @click="setStatus('spam')">Spam</UButton>
        <UButton v-else size="xs" color="success" variant="soft" icon="i-lucide-shield-check" :loading="busy" @click="setStatus('read')">Not spam</UButton>
        <UButton size="xs" variant="ghost" icon="i-lucide-mail" :loading="busy" @click="setStatus('new')">Mark unread</UButton>
        <USelect
          v-if="openMessage?.direction === 'inbound'"
          :model-value="openMessage.category ?? undefined"
          :items="CATEGORY_ITEMS"
          placeholder="Category"
          size="xs"
          class="w-28"
          aria-label="Category"
          @update:model-value="(v: string) => setCategory(v)"
        />
        <UButton v-if="canDelete" size="xs" color="error" variant="ghost" icon="i-lucide-trash-2" :loading="busy" @click="remove">Delete</UButton>
      </div>
    </div>

    <div v-for="m in data.thread" :key="m.id" class="rounded-xl border p-4 space-y-3" :class="m.direction === 'outbound' ? 'border-primary-200 dark:border-primary-900 bg-primary-50/40 dark:bg-primary-950/30' : 'border-gray-200 dark:border-gray-800'">
      <div class="flex flex-wrap items-start justify-between gap-2 text-sm">
        <div class="min-w-0">
          <p class="font-medium text-gray-900 dark:text-white break-all">
            <UIcon v-if="m.direction === 'outbound'" name="i-lucide-reply" class="w-3.5 h-3.5 mr-1 align-[-2px]" />{{ sender(m) }}
          </p>
          <p class="text-xs text-gray-400 break-all">to {{ m.toAddress }}<template v-if="m.ccAddresses?.length">, {{ m.direction === 'outbound' ? 'copied to' : 'also' }} {{ m.ccAddresses.join(', ') }}</template></p>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <UBadge v-if="m.category" :label="m.category" variant="soft" size="xs" :color="m.category === 'lead' ? 'success' : m.category === 'support' ? 'info' : 'neutral'" />
          <span class="text-xs text-gray-400">{{ formatLocalDateTime(m.createdAt) }}</span>
        </div>
      </div>

      <UAlert v-if="authWarning(m)" color="warning" variant="soft" icon="i-lucide-triangle-alert" :description="authWarning(m)!" />
      <p v-if="m.aiSummary" class="text-xs text-gray-500"><UIcon name="i-lucide-sparkles" class="w-3 h-3 align-[-1px]" /> {{ m.aiSummary }}</p>

      <AdminInboxMessageBody :html="m.htmlBody" :text="m.textBody" :message-id="m.id" :attachments="m.attachments" />

      <div v-if="m.attachments.length" class="flex flex-wrap gap-2">
        <component
          :is="a.available ? 'a' : 'span'"
          v-for="a in m.attachments"
          :key="a.index"
          :href="a.available ? `/api/v1/inbox/${m.id}/attachments/${a.index}` : undefined"
          class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-gray-200 dark:border-gray-700 text-xs"
          :class="a.available ? 'hover:bg-gray-50 dark:hover:bg-gray-800' : 'opacity-50'"
          :title="a.available ? 'Download' : 'Not stored — no R2 bucket was bound when this arrived'"
        >
          <UIcon name="i-lucide-paperclip" class="w-3.5 h-3.5" />
          {{ a.filename }} <span class="text-gray-400">{{ formatBytes(a.size) }}</span>
        </component>
      </div>
    </div>

    <UCard v-if="latestInbound">
      <div class="space-y-3">
        <div class="flex items-center justify-between gap-2">
          <p class="text-sm font-medium text-gray-900 dark:text-white">
            Reply to {{ latestInbound.replyToAddress || latestInbound.fromName || latestInbound.fromAddress }}
            <span v-if="latestInbound.replyToAddress" class="block text-xs font-normal text-gray-500">The sender asked for replies to go to this address.</span>
          </p>
          <UButton size="xs" variant="ghost" icon="i-lucide-sparkles" :loading="suggesting" @click="suggestReply">Draft with AI</UButton>
        </div>
        <UTextarea v-model="reply" :rows="8" autoresize placeholder="Write your reply…" class="w-full" />
        <UCheckbox
          v-if="latestInbound.ccAddresses?.length"
          v-model="replyAll"
          label="Reply all"
          :description="`Also send it to ${latestInbound.ccAddresses.join(', ')}`"
        />
        <UFormField label="Copy in (optional)" :hint="`Up to ${MAX_TYPED_CC} addresses`" :error="ccProblem || undefined">
          <UInput v-model="ccText" placeholder="name@example.com" class="w-full" autocomplete="off" />
        </UFormField>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <UCheckbox v-model="includeQuote" label="Quote the original message" />
          <UButton icon="i-lucide-send" :loading="sending" :disabled="!reply.trim() || !!ccProblem" @click="sendReply">Send reply</UButton>
        </div>
      </div>
    </UCard>
  </div>
</template>

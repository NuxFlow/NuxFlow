<script setup lang="ts">
import {
  MAX_OUTBOUND_ATTACHMENTS,
  MAX_OUTBOUND_ATTACHMENT_BYTES,
  type InboxTeamMember,
  type InboxThreadMessage,
  type InboxThreadResponse,
} from '#shared/lib/inbox-types'

const props = defineProps<{ messageId: string; canDelete: boolean; teamMembers?: InboxTeamMember[] }>()
const emit = defineEmits<{ changed: []; deleted: [] }>()

const { run, isRunning } = useAdminAction()
const { confirm } = useConfirm()

// Plain string-typed URLs: /api/v1/inbox/:id has sibling routes under an [id]/ folder, the
// pattern that collapses Nitro's typed $fetch method inference (see CLAUDE.md).
const messageUrl = computed<string>(() => `/api/v1/inbox/${props.messageId}`)
const { data, pending, refresh } = await useFetch<InboxThreadResponse>(messageUrl, { watch: [messageUrl] })

const reply = ref('')
const includeQuote = ref(true)
const replyFiles = ref<File[]>([])
const replyFileInput = ref<HTMLInputElement | null>(null)
const replyFileError = ref('')
const sending = computed(() => isRunning('send'))
const suggesting = computed(() => isRunning('suggest'))
const busy = computed(() => isRunning('message'))
const savingNotes = computed(() => isRunning('notes'))

// Internal staff notes & assignee
const UNASSIGNED = '__unassigned__'
const assigneeOptions = computed(() => [
  { label: 'Unassigned', value: UNASSIGNED },
  ...(props.teamMembers ?? []).map(m => ({ label: m.name || m.email, value: m.id })),
])
const notesDraft = ref('')
const notesOpen = ref(false)
watch(() => data.value?.message.notes, (val) => {
  notesDraft.value = val ?? ''
  if (val) notesOpen.value = true
}, { immediate: true })
const notesDirty = computed(() => (notesDraft.value.trim() || null) !== (data.value?.message.notes?.trim() || null))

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
  replyFiles.value = []
  replyFileError.value = ''
})

const latestInbound = computed(() => [...(data.value?.thread ?? [])].reverse().find(m => m.direction === 'inbound'))
const hasUnreadInThread = computed(() => (data.value?.thread ?? []).some(m => m.direction === 'inbound' && m.status === 'new'))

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

async function setStatus(status: InboxThreadMessage['status'], scope: 'message' | 'thread' = 'message') {
  const url: string = messageUrl.value
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'PATCH', body: { status, scope } })
    // Opening a message (the GET) marks it read, so re-fetching after "Mark unread" would
    // undo it straight away (QA BUG-020). Show the change here instead.
    if (status === 'new' && data.value) {
      const id = data.value.message.id
      data.value = {
        ...data.value,
        message: { ...data.value.message, status },
        thread: data.value.thread.map(m => m.id === id ? { ...m, status } : m),
      }
    }
    else {
      await refresh()
    }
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
    await $fetch<Record<string, unknown>>(url, { method: 'PATCH', body: { category } })
    await refresh()
    emit('changed')
  }, { errorTitle: "Couldn't change the category", key: 'message' })
}

async function setAssignee(value: string) {
  const url: string = messageUrl.value
  const assignedToUserId = value === UNASSIGNED ? null : value
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'PATCH', body: { assignedToUserId } })
    await refresh()
    emit('changed')
  }, { errorTitle: "Couldn't update assignee", key: 'message' })
}

async function saveNotes() {
  const url: string = messageUrl.value
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'PATCH', body: { notes: notesDraft.value } })
    await refresh()
    emit('changed')
  }, { successTitle: 'Notes saved', errorTitle: "Couldn't save notes", key: 'notes' })
}

async function remove(scope: 'message' | 'thread' = 'message') {
  const count = data.value?.thread.length ?? 1
  const ok = await confirm(scope === 'thread'
    ? {
        title: `Delete all ${count} messages in this thread permanently?`,
        description: 'Every message and attachment in this conversation will be permanently removed.',
        confirmLabel: 'Delete thread',
      }
    : {
        title: 'Delete this message permanently?',
        description: 'The message and its attachments are removed. Other messages in the conversation are kept.',
        confirmLabel: 'Delete',
      })
  if (!ok) return
  const url: string = scope === 'thread' ? `${messageUrl.value}?scope=thread` : messageUrl.value
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'DELETE' })
    emit('deleted')
  }, { errorTitle: scope === 'thread' ? "Couldn't delete thread" : "Couldn't delete message", key: 'message' })
}

function onPickReplyFiles(e: Event) {
  const input = e.target as HTMLInputElement
  const picked = Array.from(input.files ?? [])
  input.value = ''
  if (!picked.length) return
  const next = [...replyFiles.value, ...picked]
  if (next.length > MAX_OUTBOUND_ATTACHMENTS) {
    replyFileError.value = `You can attach at most ${MAX_OUTBOUND_ATTACHMENTS} files.`
    return
  }
  const totalBytes = next.reduce((sum, f) => sum + f.size, 0)
  if (totalBytes > MAX_OUTBOUND_ATTACHMENT_BYTES) {
    replyFileError.value = 'Attachments cannot exceed 10 MB in total.'
    return
  }
  replyFileError.value = ''
  replyFiles.value = next
}

function removeReplyFile(index: number) {
  replyFiles.value = replyFiles.value.filter((_, i) => i !== index)
  replyFileError.value = ''
}

async function suggestReply() {
  const url: string = `${messageUrl.value}/suggest-reply`
  const res = await run(() => $fetch<{ suggestion: string }>(url, { method: 'POST' }), { errorTitle: "Couldn't draft a reply", key: 'suggest' })
  if (res) reply.value = res.suggestion
}

async function sendReply() {
  if (!reply.value.trim() || !latestInbound.value || replyFileError.value) return
  const url: string = `/api/v1/inbox/${latestInbound.value.id}/reply`
  await run(async () => {
    if (replyFiles.value.length) {
      const form = new FormData()
      form.append('body', reply.value)
      form.append('quote', String(includeQuote.value))
      form.append('replyAll', String(replyAll.value))
      if (typedCc.value.length) form.append('cc', JSON.stringify(typedCc.value))
      for (const file of replyFiles.value) form.append('attachments', file, file.name)
      await $fetch<{ id: string }>(url, { method: 'POST', body: form })
    }
    else {
      await $fetch<{ id: string }>(url, { method: 'POST', body: { body: reply.value, quote: includeQuote.value, replyAll: replyAll.value, cc: typedCc.value } })
    }
    reply.value = ''
    replyAll.value = false
    ccText.value = ''
    replyFiles.value = []
    replyFileError.value = ''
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
        <UButton v-if="hasUnreadInThread" size="xs" variant="soft" color="primary" icon="i-lucide-mail-check" :loading="busy" @click="setStatus('read', 'thread')">Mark thread read</UButton>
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
        <UButton v-if="canDelete" size="xs" color="error" variant="ghost" icon="i-lucide-trash-2" :loading="busy" @click="remove('message')">Delete</UButton>
        <UButton v-if="canDelete && data.thread.length > 1" size="xs" color="error" variant="soft" icon="i-lucide-trash-2" :loading="busy" @click="remove('thread')">Delete thread</UButton>
      </div>
    </div>

    <!-- Assignment & internal notes -->
    <div class="rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50/60 dark:bg-gray-900/40 p-3 space-y-2.5">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-user-check" class="w-4 h-4 text-gray-400" />
          <span class="text-xs font-medium text-gray-600 dark:text-gray-300">Assigned to</span>
          <USelect
            :model-value="data.message.assignedToUserId ?? UNASSIGNED"
            :items="assigneeOptions"
            size="xs"
            class="w-44"
            aria-label="Assigned to"
            @update:model-value="(v: string) => setAssignee(v)"
          />
        </div>
        <UButton
          size="xs"
          variant="ghost"
          icon="i-lucide-sticky-note"
          @click="notesOpen = !notesOpen"
        >
          {{ notesOpen ? 'Hide notes' : (data.message.notes ? 'Show notes' : 'Add internal note') }}
        </UButton>
      </div>
      <div v-if="notesOpen" class="space-y-2">
        <UTextarea
          v-model="notesDraft"
          :rows="3"
          autoresize
          placeholder="Internal team notes (never sent to the customer)…"
          class="w-full"
        />
        <div class="flex justify-end">
          <UButton size="xs" :loading="savingNotes" :disabled="!notesDirty" @click="saveNotes">Save notes</UButton>
        </div>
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
        <div class="space-y-2">
          <input ref="replyFileInput" type="file" multiple class="hidden" @change="onPickReplyFiles">
          <div class="flex items-center gap-2">
            <UButton size="xs" variant="outline" icon="i-lucide-paperclip" @click="replyFileInput?.click()">Attach files</UButton>
            <span class="text-xs text-gray-400">Up to {{ MAX_OUTBOUND_ATTACHMENTS }} files, 10 MB total</span>
          </div>
          <p v-if="replyFileError" class="text-xs text-red-500">{{ replyFileError }}</p>
          <div v-if="replyFiles.length" class="flex flex-wrap gap-1.5">
            <span
              v-for="(f, idx) in replyFiles"
              :key="`${f.name}-${idx}`"
              class="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border border-gray-200 dark:border-gray-700 text-xs"
            >
              <UIcon name="i-lucide-file" class="w-3.5 h-3.5 text-gray-400" />
              <span class="max-w-44 truncate">{{ f.name }}</span>
              <span class="text-gray-400">{{ formatBytes(f.size) }}</span>
              <button type="button" class="text-gray-400 hover:text-gray-700 dark:hover:text-gray-200" aria-label="Remove attachment" @click="removeReplyFile(idx)">
                <UIcon name="i-lucide-x" class="w-3 h-3" />
              </button>
            </span>
          </div>
        </div>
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
          <UButton icon="i-lucide-send" :loading="sending" :disabled="!reply.trim() || !!ccProblem || !!replyFileError" @click="sendReply">Send reply</UButton>
        </div>
      </div>
    </UCard>
  </div>
</template>

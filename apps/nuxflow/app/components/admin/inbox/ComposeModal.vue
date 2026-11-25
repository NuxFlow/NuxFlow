<script setup lang="ts">
import {
  MAX_OUTBOUND_ATTACHMENTS,
  MAX_OUTBOUND_ATTACHMENT_BYTES,
  type Mailbox,
} from '#shared/lib/inbox-types'

const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{ mailboxes: Mailbox[] }>()
const emit = defineEmits<{ sent: [id: string] }>()

const { run, isRunning } = useAdminAction()
const sending = computed(() => isRunning('compose'))

const DEFAULT_SENDER = '__default__'
const MAX_TYPED_CC = 3

const mailboxId = ref(DEFAULT_SENDER)
const to = ref('')
const ccText = ref('')
const subject = ref('')
const body = ref('')
const files = ref<File[]>([])
const fileInput = ref<HTMLInputElement | null>(null)
const fileError = ref('')

const sendableMailboxes = computed(() => props.mailboxes.filter(m => m.enabled && m.localPart !== '*'))
const mailboxOptions = computed(() => [
  { label: 'Default site sender', value: DEFAULT_SENDER },
  ...sendableMailboxes.value.map(m => ({ label: `${m.name} (${m.siteAddress})`, value: m.id })),
])

const typedCc = computed(() => ccText.value.split(/[\s,;]+/).map(a => a.trim()).filter(Boolean))
const EMAIL_RE = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/
const toProblem = computed(() => {
  const v = to.value.trim()
  if (!v) return ''
  return EMAIL_RE.test(v) ? '' : `"${v}" isn't an email address.`
})
const ccProblem = computed(() => {
  if (typedCc.value.length > MAX_TYPED_CC) return `Copy in at most ${MAX_TYPED_CC} people here.`
  const bad = typedCc.value.find(a => !EMAIL_RE.test(a))
  return bad ? `"${bad}" isn't an email address.` : ''
})

const canSend = computed(() =>
  !!to.value.trim()
  && !toProblem.value
  && !ccProblem.value
  && !fileError.value
  && !!subject.value.trim()
  && !!body.value.trim(),
)

function onPickFiles(e: Event) {
  const input = e.target as HTMLInputElement
  const picked = Array.from(input.files ?? [])
  input.value = ''
  if (!picked.length) return
  const next = [...files.value, ...picked]
  if (next.length > MAX_OUTBOUND_ATTACHMENTS) {
    fileError.value = `You can attach at most ${MAX_OUTBOUND_ATTACHMENTS} files.`
    return
  }
  const totalBytes = next.reduce((sum, f) => sum + f.size, 0)
  if (totalBytes > MAX_OUTBOUND_ATTACHMENT_BYTES) {
    fileError.value = 'Attachments cannot exceed 10 MB in total.'
    return
  }
  fileError.value = ''
  files.value = next
}

function removeFile(index: number) {
  files.value = files.value.filter((_, i) => i !== index)
  fileError.value = ''
}

function reset() {
  mailboxId.value = DEFAULT_SENDER
  to.value = ''
  ccText.value = ''
  subject.value = ''
  body.value = ''
  files.value = []
  fileError.value = ''
}

async function send() {
  if (!canSend.value) return
  const res = await run(async () => {
    const url: string = '/api/v1/inbox'
    const selectedMailbox = mailboxId.value === DEFAULT_SENDER ? undefined : mailboxId.value
    if (files.value.length) {
      const form = new FormData()
      form.append('to', to.value.trim())
      if (typedCc.value.length) form.append('cc', JSON.stringify(typedCc.value))
      form.append('subject', subject.value.trim())
      form.append('body', body.value)
      if (selectedMailbox) form.append('mailboxId', selectedMailbox)
      for (const file of files.value) form.append('attachments', file, file.name)
      return await $fetch<{ id: string }>(url, { method: 'POST', body: form })
    }
    return await $fetch<{ id: string }>(url, {
      method: 'POST',
      body: {
        kind: 'compose',
        to: to.value.trim(),
        cc: typedCc.value,
        subject: subject.value.trim(),
        body: body.value,
        ...(selectedMailbox ? { mailboxId: selectedMailbox } : {}),
      },
    })
  }, { successTitle: 'Email sent', errorTitle: "Couldn't send email", key: 'compose' })

  if (res) {
    reset()
    open.value = false
    emit('sent', res.id)
  }
}
</script>

<template>
  <UModal v-model:open="open" title="New email" description="Send an email from this site's inbox">
    <template #body>
      <div class="space-y-4">
        <UFormField v-if="sendableMailboxes.length" label="From">
          <USelect v-model="mailboxId" :items="mailboxOptions" class="w-full" />
        </UFormField>

        <UFormField label="To" required :error="toProblem || undefined">
          <UInput v-model="to" type="email" placeholder="recipient@example.com" class="w-full" autocomplete="off" />
        </UFormField>

        <UFormField label="Copy in (optional)" :hint="`Up to ${MAX_TYPED_CC} addresses`" :error="ccProblem || undefined">
          <UInput v-model="ccText" placeholder="name@example.com" class="w-full" autocomplete="off" />
        </UFormField>

        <UFormField label="Subject" required>
          <UInput v-model="subject" placeholder="Subject" class="w-full" />
        </UFormField>

        <UFormField label="Message" required>
          <UTextarea v-model="body" :rows="8" autoresize placeholder="Write your email…" class="w-full" />
        </UFormField>

        <div class="space-y-2">
          <input ref="fileInput" type="file" multiple class="hidden" @change="onPickFiles">
          <div class="flex items-center gap-2">
            <UButton size="xs" variant="outline" icon="i-lucide-paperclip" @click="fileInput?.click()">
              Attach files
            </UButton>
            <span class="text-xs text-gray-400">Up to {{ MAX_OUTBOUND_ATTACHMENTS }} files, 10 MB total</span>
          </div>
          <p v-if="fileError" class="text-xs text-red-500">{{ fileError }}</p>
          <div v-if="files.length" class="flex flex-wrap gap-1.5">
            <span
              v-for="(f, idx) in files"
              :key="`${f.name}-${idx}`"
              class="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg border border-gray-200 dark:border-gray-700 text-xs"
            >
              <UIcon name="i-lucide-file" class="w-3.5 h-3.5 text-gray-400" />
              <span class="max-w-44 truncate">{{ f.name }}</span>
              <span class="text-gray-400">{{ formatBytes(f.size) }}</span>
              <button type="button" class="text-gray-400 hover:text-gray-700 dark:hover:text-gray-200" aria-label="Remove attachment" @click="removeFile(idx)">
                <UIcon name="i-lucide-x" class="w-3 h-3" />
              </button>
            </span>
          </div>
        </div>
      </div>
    </template>

    <template #footer>
      <div class="flex justify-end gap-2 w-full">
        <UButton variant="ghost" @click="open = false">Cancel</UButton>
        <UButton icon="i-lucide-send" :loading="sending" :disabled="!canSend" @click="send">Send email</UButton>
      </div>
    </template>
  </UModal>
</template>

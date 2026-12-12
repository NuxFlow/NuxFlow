<script setup lang="ts">
import { CHAT_DOCUMENT_LIMITS, CHAT_DOCUMENT_TYPES, type ChatbotIndexStatus, type ChatbotStatusResponse, type ChatKnowledgeEntry, type ChatKnowledgeKind } from '#shared/lib/chatbot'

const props = defineProps<{ status: ChatbotStatusResponse }>()
const emit = defineEmits<{ changed: [] }>()

const { run, isRunning } = useAdminAction()
// The wrangler.toml note is for whoever runs the Worker; a site admin can't act on it (QA BUG-031).
const isOperator = (await fetchAdminAccess())?.isSuperAdmin === true
const { confirm } = useConfirm()
const { data, refresh } = await useFetch<{ entries: ChatKnowledgeEntry[] }>('/_nuxflow/chatbot', { query: { view: 'knowledge' } })
const entries = computed(() => data.value?.entries ?? [])
const index = ref<ChatbotIndexStatus>(props.status.index)
watch(() => props.status.index, (v) => { index.value = v })

const editing = ref(false)
const form = reactive({ id: undefined as string | undefined, kind: 'faq' as ChatKnowledgeKind, title: '', body: '', enabled: true })
const bodyMax = computed(() => form.kind === 'document' ? CHAT_DOCUMENT_LIMITS.chars : CHAT_DOCUMENT_LIMITS.entryChars)

// Documents: the file's text is learnt; the file itself isn't kept.
const fileInput = ref<HTMLInputElement | null>(null)
const accept = Object.keys(CHAT_DOCUMENT_TYPES).map(e => `.${e}`).join(',')
const typeList = Object.values(CHAT_DOCUMENT_TYPES).map(t => t.label).join(', ')
async function upload(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  const fd = new FormData()
  fd.append('file', file)
  const res = await run(() => $fetch<{ id: string; characters: number; truncated: boolean }>('/_nuxflow/chatbot', { method: 'POST', body: fd }), {
    errorTitle: "Couldn't read that document",
    key: 'upload',
    successTitle: r => r.truncated
      ? `Added — but it's long, so only the first ${CHAT_DOCUMENT_LIMITS.chars.toLocaleString()} characters are used`
      : `Added ${file.name} (${r.characters.toLocaleString()} characters)`,
  })
  if (!res) return
  await refresh()
  emit('changed')
}

function sizeText(bytes: number | null): string {
  if (!bytes) return ''
  return bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`
}
const kindLabel: Record<ChatKnowledgeKind, string> = { faq: 'Q&A', text: 'Text', document: 'Document' }

function openNew(kind: 'faq' | 'text') {
  Object.assign(form, { id: undefined, kind, title: '', body: '', enabled: true })
  editing.value = true
}
function openEdit(e: ChatKnowledgeEntry) {
  // A document keeps its kind; its text can still be corrected here.
  Object.assign(form, { id: e.id, kind: e.kind, title: e.title, body: e.body, enabled: e.enabled })
  editing.value = true
}

async function save() {
  const res = await run(() => $fetch<{ id: string }>('/_nuxflow/chatbot', { method: 'POST', body: { action: 'knowledge-save', ...form } }), {
    successTitle: form.id ? 'Entry updated' : 'Entry added',
    errorTitle: "Couldn't save the entry",
    key: 'save',
  })
  if (!res) return
  editing.value = false
  await refresh()
  emit('changed')
}

async function remove(e: ChatKnowledgeEntry) {
  const ok = await confirm({ title: 'Delete this entry?', description: 'The chatbot stops using it within a minute or two.', confirmLabel: 'Delete', color: 'error' })
  if (!ok) return
  const res = await run(() => $fetch<{ success: boolean }>('/_nuxflow/chatbot', { method: 'POST', body: { action: 'knowledge-delete', id: e.id } }), {
    successTitle: 'Entry deleted', errorTitle: "Couldn't delete the entry", key: `delete:${e.id}`,
  })
  if (res) {
    await refresh()
    emit('changed')
  }
}

async function syncNow() {
  const res = await run(() => $fetch<{ done: boolean; stopped?: string; index: ChatbotIndexStatus }>('/_nuxflow/chatbot', { method: 'POST', body: { action: 'sync' } }), {
    errorTitle: "Couldn't update the chatbot",
    key: 'sync',
    successTitle: r => r.stopped === 'allowance' ? 'Paused: this month\'s chat AI allowance is used up' : r.done ? 'Up to date' : 'Part-way there — it carries on by itself',
  })
  if (res) index.value = res.index
}
</script>

<template>
  <div class="space-y-4">
    <UCard>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div class="text-sm">
          <template v-if="index.indexAvailable">
            <p class="font-medium">
              Learnt {{ index.learnt.toLocaleString() }} {{ index.learnt === 1 ? 'page or entry' : 'pages and entries' }}
              <span v-if="index.pending" class="text-amber-600"> · {{ index.pending.toLocaleString() }} still to learn</span>
            </p>
            <p class="text-gray-500 dark:text-gray-400">New and changed pages are picked up by themselves within a minute or two.</p>
          </template>
          <p v-else-if="isOperator" class="text-gray-500 dark:text-gray-400">
            This installation has no search index (Vectorize), so the chatbot only knows your business details from Settings → Business. Pages and the entries below need the <code>[[vectorize]]</code> binding in wrangler.toml.
          </p>
          <p v-else class="text-gray-500 dark:text-gray-400">
            The chatbot can't learn your pages or the entries below yet: the search it learns from isn't set up where this site is hosted. Until then it only knows your business details from Settings → Business. Ask your host to switch it on.
          </p>
        </div>
        <UButton v-if="index.indexAvailable" variant="outline" icon="i-lucide-refresh-cw" :loading="isRunning('sync')" @click="syncNow">Update now</UButton>
      </div>
    </UCard>

    <UCard>
      <template #header>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 class="font-semibold">Knowledge</h2>
            <p class="text-sm text-gray-500 dark:text-gray-400">Answers to common questions, documents (price lists, menus, policies) and anything else it should know that isn't on your pages.</p>
          </div>
          <div class="flex flex-wrap gap-2">
            <UButton icon="i-lucide-plus" @click="openNew('faq')">Question &amp; answer</UButton>
            <UButton variant="outline" icon="i-lucide-plus" @click="openNew('text')">Text</UButton>
            <UButton variant="outline" icon="i-lucide-file-up" :loading="isRunning('upload')" @click="fileInput?.click()">Document</UButton>
            <input ref="fileInput" type="file" class="hidden" :accept="accept" @change="upload">
          </div>
        </div>
      </template>

      <p class="text-xs text-gray-500 mb-3">Documents: {{ typeList }}, up to 10 MB. Only the text is kept, not the file. PDFs and Office files need Workers AI; scanned PDFs (pictures of text) can't be read.</p>
      <p v-if="!entries.length" class="text-sm text-gray-500">Nothing yet. Add the questions people ask you most — the chatbot uses your answers word for word.</p>
      <ul v-else class="divide-y divide-gray-200 dark:divide-gray-800">
        <li v-for="e in entries" :key="e.id" class="py-3 flex items-start justify-between gap-3">
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <UBadge size="xs" variant="soft" :color="e.kind === 'faq' ? 'primary' : e.kind === 'document' ? 'info' : 'neutral'">{{ kindLabel[e.kind] }}</UBadge>
              <UBadge v-if="!e.enabled" size="xs" variant="soft" color="warning">Off</UBadge>
              <p class="font-medium text-sm truncate">{{ e.title }}</p>
            </div>
            <p v-if="e.kind === 'document'" class="text-xs text-gray-500 mt-1">{{ e.fileName }}<template v-if="e.fileSize"> · {{ sizeText(e.fileSize) }}</template> · {{ e.body.length.toLocaleString() }} characters</p>
            <p class="text-sm text-gray-500 dark:text-gray-400 line-clamp-2 mt-1">{{ e.body }}</p>
          </div>
          <div class="flex gap-1 shrink-0">
            <UButton size="xs" variant="ghost" icon="i-lucide-pencil" aria-label="Edit" @click="openEdit(e)" />
            <UButton size="xs" variant="ghost" color="error" icon="i-lucide-trash-2" aria-label="Delete" :loading="isRunning(`delete:${e.id}`)" @click="remove(e)" />
          </div>
        </li>
      </ul>
    </UCard>

    <UModal v-model:open="editing" :title="form.id ? (form.kind === 'document' ? 'Edit document' : 'Edit entry') : form.kind === 'faq' ? 'New question and answer' : 'New text'">
      <template #body>
        <div class="space-y-4">
          <UFormField :label="form.kind === 'faq' ? 'Question' : 'Title'" required>
            <UInput v-model="form.title" maxlength="300" class="w-full" :placeholder="form.kind === 'faq' ? 'Do you offer gift vouchers?' : 'Delivery area'" />
          </UFormField>
          <UFormField :label="form.kind === 'faq' ? 'Answer' : 'Text'" required>
            <UTextarea v-model="form.body" :rows="form.kind === 'document' ? 14 : 6" :maxlength="bodyMax" class="w-full" />
          </UFormField>
          <USwitch v-model="form.enabled" label="The chatbot uses this" />
        </div>
      </template>
      <template #footer>
        <div class="flex justify-end gap-2 w-full">
          <UButton variant="ghost" color="neutral" @click="editing = false">Cancel</UButton>
          <UButton :loading="isRunning('save')" :disabled="!form.title.trim() || !form.body.trim()" @click="save">Save</UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>

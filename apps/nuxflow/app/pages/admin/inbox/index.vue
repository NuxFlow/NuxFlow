<script setup lang="ts">
import type { InboxFolder, InboxListResponse, InboxMessage, InboxTeamMember, MailboxesResponse } from '#shared/lib/inbox-types'
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Inbox' })

const folders: { label: string; value: InboxFolder; icon: string }[] = [
  { label: 'Inbox', value: 'inbox', icon: 'i-lucide-inbox' },
  { label: 'Unread', value: 'new', icon: 'i-lucide-mail' },
  { label: 'Sent', value: 'sent', icon: 'i-lucide-send' },
  { label: 'Archived', value: 'archived', icon: 'i-lucide-archive' },
  { label: 'Spam', value: 'spam', icon: 'i-lucide-shield-x' },
]

const route = useRoute()
const router = useRouter()
const { run, isRunning } = useAdminAction()
const { confirm } = useConfirm()

const folder = ref<InboxFolder>('inbox')
// 'all' rather than undefined: the menu showed a blank box for an undefined value (QA GAP-014).
const ALL_CATEGORIES = 'all'
const category = ref<string>(ALL_CATEGORIES)
const ALL_ASSIGNEES = '__all__'
const assignedTo = ref(ALL_ASSIGNEES)
const search = ref('')
const debouncedSearch = ref('')
let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(search, (value) => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { debouncedSearch.value = value }, 300)
})
const page = ref(1)
const composeOpen = ref(false)
const selectedIds = ref<string[]>([])
const bulkBusy = computed(() => isRunning('bulk'))

const selectedId = computed<string | null>(() => (typeof route.query.message === 'string' ? route.query.message : null))

const access = await fetchAdminAccess()
const isAdmin = computed(() => roleAtLeast(access?.role, 'admin') || !!access?.isSuperAdmin)

// Which address the mail came to (admins, who can list the addresses). A sentinel for "all":
// a select item can't have '' as its value.
const ALL_MAILBOXES = '__all__'
const mailboxFilter = ref(ALL_MAILBOXES)

const { data, pending, error, refresh } = await useFetch<InboxListResponse>('/api/v1/inbox', {
  query: computed(() => ({
    folder: folder.value,
    category: category.value === ALL_CATEGORIES ? undefined : category.value,
    assignedTo: assignedTo.value === ALL_ASSIGNEES ? undefined : assignedTo.value,
    q: debouncedSearch.value || undefined,
    page: page.value,
    mailboxId: mailboxFilter.value === ALL_MAILBOXES ? undefined : mailboxFilter.value,
  })),
  watch: [folder, category, assignedTo, debouncedSearch, page, mailboxFilter],
  default: () => ({ messages: [], total: 0, unread: 0, page: 1, limit: 50 }),
})

watch(() => data.value.unread, (unread) => { setInboxUnread(unread) }, { immediate: true })
watch([folder, category, assignedTo, debouncedSearch, mailboxFilter], () => {
  page.value = 1
  selectedIds.value = []
})
watch(page, () => { selectedIds.value = [] })

const { data: mailboxData } = await useFetch<Pick<MailboxesResponse, 'mailboxes'>>('/api/v1/mailboxes', {
  default: () => ({ mailboxes: [] }),
  // Only admins can list mailboxes; editors just see the empty-state copy without the setup link.
  immediate: isAdmin.value,
})
const { data: teamData } = await useFetch<{ members: InboxTeamMember[] }>('/api/v1/inbox', {
  query: { mode: 'team' },
  default: () => ({ members: [] }),
})

const noMailboxes = computed(() => isAdmin.value && mailboxData.value.mailboxes.length === 0)
const mailboxOptions = computed(() => [
  { label: 'All addresses', value: ALL_MAILBOXES },
  ...mailboxData.value.mailboxes.map(m => ({ label: m.name, value: m.id })),
])
const assigneeFilterOptions = computed(() => [
  { label: 'All assignees', value: ALL_ASSIGNEES },
  { label: 'Unassigned', value: 'unassigned' },
  ...teamData.value.members.map(m => ({ label: m.name || m.email, value: m.id })),
])

const categoryOptions = [
  { label: 'All categories', value: ALL_CATEGORIES },
  { label: 'Leads', value: 'lead' },
  { label: 'Support', value: 'support' },
  { label: 'Other', value: 'other' },
]

const allVisibleSelected = computed(() =>
  data.value.messages.length > 0 && data.value.messages.every(m => selectedIds.value.includes(m.id)),
)

function toggleSelectAll() {
  if (allVisibleSelected.value) {
    selectedIds.value = []
  }
  else {
    selectedIds.value = data.value.messages.map(m => m.id)
  }
}

function toggleSelect(id: string) {
  if (selectedIds.value.includes(id)) {
    selectedIds.value = selectedIds.value.filter(x => x !== id)
  }
  else {
    selectedIds.value = [...selectedIds.value, id]
  }
}

async function runBulk(action: 'read' | 'new' | 'archived' | 'spam' | 'delete') {
  if (!selectedIds.value.length) return
  if (action === 'delete') {
    const ok = await confirm({
      title: `Delete ${selectedIds.value.length} ${selectedIds.value.length === 1 ? 'message' : 'messages'} permanently?`,
      description: 'The selected messages and their attachments will be permanently removed.',
      confirmLabel: 'Delete',
    })
    if (!ok) return
  }
  const ids = [...selectedIds.value]
  await run(async () => {
    const url: string = '/api/v1/inbox'
    const res = await $fetch<{ updated: number; unread: number }>(url, {
      method: 'POST',
      body: { kind: 'bulk', ids, action },
    })
    setInboxUnread(res.unread)
    selectedIds.value = []
    if (action === 'delete' && selectedId.value && ids.includes(selectedId.value)) {
      closeDetail()
    }
    await refresh()
  }, { errorTitle: "Couldn't update selected messages", key: 'bulk' })
}

function select(id: string) {
  router.replace({ query: { ...route.query, message: id } })
}

function closeDetail() {
  const { message: _message, ...rest } = route.query
  router.replace({ query: rest })
}

async function onChanged() {
  await refresh()
}

async function onDeleted() {
  closeDetail()
  await refresh()
}

async function onComposed(id: string) {
  folder.value = 'sent'
  await refresh()
  select(id)
}

function rowPartyLabel(m: InboxMessage) {
  if (m.direction === 'outbound') return `To: ${m.toAddress}`
  return m.fromName || m.fromAddress
}

function shortDate(value: string) {
  const d = parseDbDate(value)
  const today = new Date()
  return d.toDateString() === today.toDateString()
    ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : d.toLocaleDateString([], { month: 'short', day: 'numeric' })
}

const totalPages = computed(() => Math.max(1, Math.ceil(data.value.total / data.value.limit)))
</script>

<template>
  <AdminPage
    title="Inbox"
    :description="`Email sent to this site's addresses${data.unread ? ` · ${data.unread} unread` : ''}`"
    width="wide"
  >
    <template #actions>
      <UButton icon="i-lucide-pen-square" @click="composeOpen = true">Compose</UButton>
      <UButton v-if="isAdmin" to="/admin/inbox/mailboxes" variant="outline" color="neutral" icon="i-lucide-at-sign">Addresses</UButton>
    </template>

    <UAlert v-if="error" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(error, 'Could not load the inbox')" />

    <UAlert
      v-if="noMailboxes"
      color="info"
      variant="soft"
      icon="i-lucide-info"
      title="No receiving addresses yet"
      description="Create an address such as contact@ or leads@ and connect your domain, and email sent to it lands here."
      :actions="[{ label: 'Set up addresses', to: '/admin/inbox/mailboxes' }]"
    />

    <div class="grid gap-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
      <!-- List -->
      <div class="space-y-3 min-w-0" :class="selectedId ? 'hidden lg:block' : ''">
        <div class="flex gap-1 p-1 bg-gray-100 dark:bg-gray-800 rounded-xl overflow-x-auto">
          <button
            v-for="f in folders"
            :key="f.value"
            class="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors whitespace-nowrap"
            :class="folder === f.value
              ? 'bg-white dark:bg-gray-900 shadow-sm text-gray-900 dark:text-white'
              : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'"
            @click="folder = f.value"
          >
            <UIcon :name="f.icon" class="w-4 h-4" />
            {{ f.label }}
          </button>
        </div>

        <div class="flex gap-2">
          <UInput v-model="search" icon="i-lucide-search" placeholder="Search messages…" class="flex-1 min-w-0" />
          <USelect v-if="folder !== 'sent'" v-model="category" :items="categoryOptions" aria-label="Category" class="w-40" />
        </div>
        <div class="flex flex-wrap gap-2">
          <USelect
            v-if="mailboxData.mailboxes.length > 1"
            v-model="mailboxFilter"
            :items="mailboxOptions"
            aria-label="Address"
            class="w-full sm:w-52"
          />
          <USelect
            v-if="teamData.members.length > 0"
            v-model="assignedTo"
            :items="assigneeFilterOptions"
            aria-label="Assignee"
            class="w-full sm:w-48"
          />
        </div>

        <!-- Bulk action bar -->
        <div v-if="data.messages.length" class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-xl border border-gray-200 dark:border-gray-800 bg-gray-50/70 dark:bg-gray-900/50">
          <UCheckbox
            :model-value="allVisibleSelected"
            :label="selectedIds.length ? `${selectedIds.length} selected` : 'Select all'"
            @update:model-value="toggleSelectAll"
          />
          <div v-if="selectedIds.length" class="flex flex-wrap items-center gap-1">
            <template v-if="folder !== 'sent'">
              <UButton size="xs" variant="ghost" icon="i-lucide-mail-open" :loading="bulkBusy" @click="runBulk('read')">Read</UButton>
              <UButton size="xs" variant="ghost" icon="i-lucide-mail" :loading="bulkBusy" @click="runBulk('new')">Unread</UButton>
              <UButton size="xs" variant="ghost" icon="i-lucide-archive" :loading="bulkBusy" @click="runBulk('archived')">Archive</UButton>
              <UButton size="xs" variant="ghost" color="warning" icon="i-lucide-shield-x" :loading="bulkBusy" @click="runBulk('spam')">Spam</UButton>
            </template>
            <UButton v-if="isAdmin" size="xs" variant="ghost" color="error" icon="i-lucide-trash-2" :loading="bulkBusy" @click="runBulk('delete')">Delete</UButton>
          </div>
        </div>

        <div v-if="pending && !data.messages.length" class="flex justify-center py-12">
          <UIcon name="i-lucide-loader-2" class="w-6 h-6 animate-spin text-gray-400" />
        </div>

        <div v-else-if="!data.messages.length" class="text-center py-16 text-gray-400">
          <UIcon name="i-lucide-inbox" class="w-12 h-12 mx-auto mb-3 opacity-30" />
          <p class="text-sm">Nothing here</p>
        </div>

        <ul v-else class="divide-y divide-gray-100 dark:divide-gray-800 rounded-xl border border-gray-200 dark:border-gray-800 overflow-hidden">
          <li v-for="m in data.messages" :key="m.id" class="flex items-start" :class="selectedId === m.id ? 'bg-primary-50 dark:bg-primary-950' : 'hover:bg-gray-50 dark:hover:bg-gray-900'">
            <div class="pl-3 pt-3.5 shrink-0">
              <UCheckbox
                :model-value="selectedIds.includes(m.id)"
                :aria-label="`Select ${m.subject || 'message'}`"
                @update:model-value="toggleSelect(m.id)"
              />
            </div>
            <button
              class="flex-1 min-w-0 text-left px-3 py-3 transition-colors"
              @click="select(m.id)"
            >
              <div class="flex items-baseline justify-between gap-3">
                <p class="text-sm truncate" :class="m.status === 'new' && m.direction === 'inbound' ? 'font-semibold text-gray-900 dark:text-white' : 'text-gray-700 dark:text-gray-300'">
                  <span v-if="m.status === 'new' && m.direction === 'inbound'" class="inline-block w-2 h-2 rounded-full bg-primary-500 mr-1.5 align-middle" />{{ rowPartyLabel(m) }}
                </p>
                <span class="text-xs text-gray-400 shrink-0">{{ shortDate(m.createdAt) }}</span>
              </div>
              <p class="text-sm truncate mt-0.5" :class="m.status === 'new' && m.direction === 'inbound' ? 'font-medium text-gray-900 dark:text-white' : 'text-gray-600 dark:text-gray-400'">
                {{ m.subject || '(no subject)' }}
                <span v-if="(m.threadCount ?? 1) > 1" class="ml-1 text-xs font-normal text-gray-400" :title="`${m.threadCount} messages in this conversation`" data-testid="inbox-thread-count">({{ m.threadCount }})</span>
              </p>
              <p class="text-xs text-gray-400 truncate mt-0.5">{{ m.aiSummary || m.snippet }}</p>
              <div class="flex flex-wrap items-center gap-1.5 mt-1.5">
                <UBadge v-if="m.mailboxName || m.direction === 'inbound'" :label="m.mailboxName ?? 'Deleted address'" variant="outline" size="xs" color="neutral" />
                <UBadge v-if="m.category" :label="m.category" variant="soft" size="xs" :color="m.category === 'lead' ? 'success' : m.category === 'support' ? 'info' : 'neutral'" />
                <UBadge v-if="m.assignedToName" :label="m.assignedToName" icon="i-lucide-user" variant="subtle" size="xs" color="neutral" />
                <UIcon v-if="m.hasNotes" name="i-lucide-sticky-note" class="w-3.5 h-3.5 text-amber-500" title="Has internal notes" />
                <UIcon v-if="m.attachmentCount" name="i-lucide-paperclip" class="w-3.5 h-3.5 text-gray-400" />
              </div>
            </button>
          </li>
        </ul>

        <div v-if="totalPages > 1" class="flex items-center justify-between text-sm text-gray-500">
          <UButton size="xs" variant="ghost" icon="i-lucide-chevron-left" :disabled="page <= 1" @click="page--">Newer</UButton>
          <span>Page {{ page }} of {{ totalPages }}</span>
          <UButton size="xs" variant="ghost" trailing-icon="i-lucide-chevron-right" :disabled="page >= totalPages" @click="page++">Older</UButton>
        </div>
      </div>

      <!-- Detail -->
      <div class="min-w-0" :class="selectedId ? '' : 'hidden lg:block'">
        <template v-if="selectedId">
          <UButton class="lg:hidden mb-3" size="xs" variant="ghost" icon="i-lucide-arrow-left" @click="closeDetail">Back</UButton>
          <AdminInboxThreadView
            :key="selectedId"
            :message-id="selectedId"
            :can-delete="isAdmin"
            :team-members="teamData.members"
            @changed="onChanged"
            @deleted="onDeleted"
          />
        </template>
        <div v-else class="h-full min-h-64 flex items-center justify-center rounded-xl border border-dashed border-gray-200 dark:border-gray-800 text-sm text-gray-400">
          Select a message to read it
        </div>
      </div>
    </div>

    <AdminInboxComposeModal v-model:open="composeOpen" :mailboxes="mailboxData.mailboxes" @sent="onComposed" />
  </AdminPage>
</template>

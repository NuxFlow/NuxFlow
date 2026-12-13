<script setup lang="ts">
import type { MailingListResponse, MailingListStatus, MailingListSubscriber } from '#shared/lib/mailing-list-types'
import { parsePeopleList } from '#shared/lib/mailing-list-import'

const { run, isRunning } = useAdminAction()
const status = ref<MailingListStatus | 'all'>('all')
const q = ref('')
const search = ref('')
let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(q, (value) => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { search.value = value.trim() }, 300)
})
onBeforeUnmount(() => clearTimeout(searchTimer))
const page = ref(1)

watch([status, search], () => { page.value = 1 })

const { data, pending, refresh } = await useFetch<MailingListResponse>('/api/v1/mailing-list', {
  query: computed(() => ({
    status: status.value === 'all' ? undefined : status.value,
    q: search.value || undefined,
    page: page.value,
  })),
})

const statusOptions = computed(() => [
  { label: `All (${(data.value?.counts.pending ?? 0) + (data.value?.counts.subscribed ?? 0) + (data.value?.counts.unsubscribed ?? 0)})`, value: 'all' },
  { label: `Subscribed (${data.value?.counts.subscribed ?? 0})`, value: 'subscribed' },
  { label: `Waiting to confirm (${data.value?.counts.pending ?? 0})`, value: 'pending' },
  { label: `Unsubscribed (${data.value?.counts.unsubscribed ?? 0})`, value: 'unsubscribed' },
])

const conversion = computed(() => {
  const s = data.value?.stats
  if (!s || s.shown === 0) return null
  return Math.round((s.signups / s.shown) * 1000) / 10
})

type Color = 'success' | 'warning' | 'neutral'
const STATUS_UI: Record<MailingListStatus, { label: string; color: Color }> = {
  subscribed: { label: 'Subscribed', color: 'success' },
  pending: { label: 'Waiting to confirm', color: 'warning' },
  unsubscribed: { label: 'Unsubscribed', color: 'neutral' },
}

const columns = [
  { accessorKey: 'email', header: 'Email' },
  { accessorKey: 'status', header: 'Status' },
  { accessorKey: 'source', header: 'Signed up from' },
  { accessorKey: 'createdAt', header: 'Date' },
  { id: 'actions', header: actionsHeader },
]

const exportUrl = computed(() => `/api/v1/mailing-list/export${status.value === 'all' ? '' : `?status=${status.value}`}`)

// Runs are keyed by subscriber id, so each row's menu button shows its own spinner.
async function resend(row: MailingListSubscriber) {
  const url: string = `/api/v1/mailing-list/${row.id}/resend`
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'POST' })
    await refresh()
  }, { successTitle: `Confirmation email sent to ${row.email}`, errorTitle: "Couldn't send the email", key: row.id })
}

async function markUnsubscribed(row: MailingListSubscriber) {
  const url: string = `/api/v1/mailing-list/${row.id}`
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'PATCH', body: { status: 'unsubscribed' } })
    await refresh()
  }, { successTitle: `${row.email} unsubscribed`, errorTitle: "Couldn't unsubscribe", key: row.id })
}

const confirmDelete = ref<MailingListSubscriber | null>(null)

async function remove() {
  const row = confirmDelete.value
  if (!row) return
  const url: string = `/api/v1/mailing-list/${row.id}`
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'DELETE' })
    confirmDelete.value = null
    await refresh()
  }, { successTitle: `${row.email} deleted`, errorTitle: "Couldn't delete subscriber", key: row.id })
}

// ── Add people by hand, or import a list (QA GAP-014) ──────────────────────
const MAX_IMPORT = 1000
const adding = ref(false)
const addText = ref('')
const addConsent = ref(false)
const addPeople = computed(() => parsePeopleList(addText.value))
async function readImportFile(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (!file) return
  addText.value = (await file.text()).slice(0, 2_000_000)
  ;(e.target as HTMLInputElement).value = ''
}
function openAdd() {
  addText.value = ''
  addConsent.value = false
  adding.value = true
}
async function submitAdd() {
  const people = addPeople.value
  await run(async () => {
    const res = await $fetch<{ added: number; alreadyListed: number; invalid: number }>('/api/v1/mailing-list', {
      method: 'POST',
      body: { subscribers: people.slice(0, MAX_IMPORT), consent: addConsent.value, source: people.length > 1 ? 'import' : 'admin' },
    })
    adding.value = false
    await refresh()
    return res
  }, {
    key: 'add',
    errorTitle: "Couldn't add them",
    successTitle: r => [
      `Added ${r.added} ${r.added === 1 ? 'person' : 'people'}`,
      r.alreadyListed ? `${r.alreadyListed} already on the list (left as they were)` : '',
      r.invalid ? `${r.invalid} not valid addresses` : '',
    ].filter(Boolean).join('. '),
  })
}

function rowActions(row: MailingListSubscriber) {
  const items = []
  if (row.status === 'pending') {
    items.push({ label: 'Resend confirmation email', icon: 'i-lucide-send', onSelect: () => resend(row) })
  }
  if (row.status !== 'unsubscribed') {
    items.push({ label: 'Unsubscribe', icon: 'i-lucide-user-minus', onSelect: () => markUnsubscribed(row) })
  }
  items.push({ label: 'Delete (erase their data)', icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: () => { confirmDelete.value = row } })
  return [items]
}
</script>

<template>
  <div class="space-y-4">
    <UAlert
      v-if="data && !data.canSendListEmail && data.counts.pending > 0"
      color="warning"
      variant="subtle"
      icon="i-lucide-mail-warning"
      title="Confirmation emails can't be sent"
      description="Some people are waiting for a confirmation email, but this site has no third-party email provider (Resend, Brevo or ZeptoMail). List emails are never sent through Cloudflare. Set one up in Settings → Email, then resend from the menu on each row."
    />

    <div class="grid grid-cols-2 lg:grid-cols-4 gap-3">
      <UCard>
        <p class="text-xs text-gray-500 dark:text-gray-400">Subscribed</p>
        <p class="text-2xl font-bold">{{ data?.counts.subscribed ?? 0 }}</p>
      </UCard>
      <UCard>
        <p class="text-xs text-gray-500 dark:text-gray-400">Popup shown ({{ data?.stats.days ?? 30 }} days)</p>
        <p class="text-2xl font-bold">{{ data?.stats.shown ?? 0 }}</p>
      </UCard>
      <UCard>
        <p class="text-xs text-gray-500 dark:text-gray-400">Popup signups ({{ data?.stats.days ?? 30 }} days)</p>
        <p class="text-2xl font-bold">{{ data?.stats.signups ?? 0 }}</p>
      </UCard>
      <UCard>
        <p class="text-xs text-gray-500 dark:text-gray-400">Signed up after seeing it</p>
        <p class="text-2xl font-bold">{{ conversion === null ? '—' : `${conversion}%` }}</p>
      </UCard>
    </div>

    <UCard>
      <div class="flex flex-col sm:flex-row gap-2 mb-4">
        <UInput v-model="q" icon="i-lucide-search" placeholder="Search email or name" class="flex-1" />
        <USelect v-model="status" :items="statusOptions" class="sm:w-60" />
        <UButton :to="exportUrl" external download icon="i-lucide-download" variant="outline">Export CSV</UButton>
        <UButton icon="i-lucide-user-plus" data-testid="mailing-list-add" @click="openAdd">Add people</UButton>
      </div>

      <UTable
        :loading="pending"
        :columns="columns"
        :data="data?.items ?? []"
        :empty="search || status !== 'all' ? 'No subscribers match.' : 'No one has signed up yet.'"
      >
        <template #email-cell="{ row }">
          <div class="min-w-0">
            <p class="truncate">{{ row.original.email }}</p>
            <p v-if="row.original.name" class="text-xs text-gray-500 truncate">{{ row.original.name }}</p>
          </div>
        </template>
        <template #status-cell="{ row }">
          <div class="flex items-center gap-1.5">
            <UBadge :color="STATUS_UI[row.original.status].color" variant="subtle">
              {{ STATUS_UI[row.original.status].label }}
            </UBadge>
            <UTooltip v-if="row.original.syncError" :text="`Brevo sync failed: ${row.original.syncError}`">
              <UIcon name="i-lucide-triangle-alert" class="w-4 h-4 text-amber-500" />
            </UTooltip>
          </div>
        </template>
        <template #source-cell="{ row }">
          <span class="text-sm">{{ row.original.source === 'popup' ? 'Popup' : 'Signup box' }}</span>
          <span v-if="row.original.sourcePath" class="text-xs text-gray-500 block truncate">{{ row.original.sourcePath }}</span>
        </template>
        <template #createdAt-cell="{ row }">
          {{ formatLocalDate(row.original.createdAt) }}
        </template>
        <template #actions-cell="{ row }">
          <div class="flex justify-end">
            <UDropdownMenu :items="rowActions(row.original)">
              <UButton icon="i-lucide-ellipsis" variant="ghost" color="neutral" size="sm" :loading="isRunning(row.original.id)" aria-label="Actions" />
            </UDropdownMenu>
          </div>
        </template>
      </UTable>

      <div v-if="(data?.total ?? 0) > (data?.perPage ?? 50)" class="flex justify-end mt-4">
        <UPagination v-model:page="page" :total="data?.total ?? 0" :items-per-page="data?.perPage ?? 50" />
      </div>
    </UCard>

    <UModal :open="!!confirmDelete" title="Delete this subscriber?" @update:open="(v: boolean) => { if (!v) confirmDelete = null }">
      <template #body>
        <p class="text-sm">
          This erases <strong>{{ confirmDelete?.email }}</strong> and their signup record completely — use it when someone asks for their data to be deleted.
          To just stop emailing them, choose <em>Unsubscribe</em> instead, which remembers they left.
        </p>
      </template>
      <template #footer>
        <div class="flex justify-end gap-2 w-full">
          <UButton variant="ghost" @click="confirmDelete = null">Cancel</UButton>
          <UButton color="error" :loading="!!confirmDelete && isRunning(confirmDelete.id)" @click="remove">Delete</UButton>
        </div>
      </template>
    </UModal>

    <UModal v-model:open="adding" title="Add people to the list">
      <template #body>
        <div class="space-y-3 text-sm">
          <p class="text-gray-600 dark:text-gray-400">
            One person per line: an email address, optionally with a name (<code>ann@example.com, Ann</code>). Or choose a CSV exported from another list provider. Only new addresses are added: anyone already on the list, waiting to confirm or unsubscribed is left as they are.
          </p>
          <UTextarea v-model="addText" :rows="6" class="w-full" placeholder="ann@example.com, Ann&#10;bob@example.com" aria-label="People to add" data-testid="mailing-list-add-text" />
          <div class="flex items-center justify-between gap-2">
            <label class="text-primary-600 dark:text-primary-400 hover:underline cursor-pointer text-xs">
              Choose a CSV file…
              <input type="file" accept=".csv,.txt,text/csv,text/plain" class="sr-only" @change="readImportFile">
            </label>
            <span class="text-xs text-gray-500">{{ addPeople.length }} {{ addPeople.length === 1 ? 'address' : 'addresses' }} found<template v-if="addPeople.length > MAX_IMPORT"> — the first {{ MAX_IMPORT }} are added</template></span>
          </div>
          <UCheckbox v-model="addConsent" data-testid="mailing-list-add-consent" label="These people agreed to get emails from this site" description="Keep proof of that (where and when they signed up). No confirmation or welcome email is sent to them." />
        </div>
      </template>
      <template #footer>
        <div class="flex justify-end gap-2 w-full">
          <UButton variant="ghost" @click="adding = false">Cancel</UButton>
          <UButton :loading="isRunning('add')" :disabled="!addPeople.length || !addConsent" @click="submitAdd">Add {{ Math.min(addPeople.length, MAX_IMPORT) || '' }}</UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>

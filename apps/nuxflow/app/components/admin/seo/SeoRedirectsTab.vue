<script setup lang="ts">
import type { AdminRedirect, NotFoundEntry, RedirectImportResult, RedirectStatusCode } from '#shared/lib/seo-types'
const { run, isRunning, toast } = useAdminAction()
const { confirm } = useConfirm()

const { data: redirectData, refresh: refreshRedirects } = await useFetch<{ redirects: AdminRedirect[]; notFound: NotFoundEntry[] }>('/api/v1/redirects')
const search = ref('')
const redirects = computed(() => {
  const all = redirectData.value?.redirects ?? []
  const q = search.value.trim().toLowerCase()
  return q ? all.filter(r => r.from.toLowerCase().includes(q) || r.to.toLowerCase().includes(q)) : all
})
const notFoundLogs = computed(() => redirectData.value?.notFound ?? [])
const formCard = ref<HTMLElement | null>(null)

const statusOptions: { label: string; value: RedirectStatusCode }[] = [
  { label: '301 — Moved permanently', value: 301 },
  { label: '308 — Permanent (keeps method)', value: 308 },
  { label: '302 — Temporary', value: 302 },
  { label: '307 — Temporary (keeps method)', value: 307 },
  { label: '410 — Gone (removed for good)', value: 410 },
]

const STATUS_BADGE: Record<RedirectStatusCode, { label: string; color: 'info' | 'warning' | 'error' }> = {
  301: { label: 'Permanent', color: 'info' },
  308: { label: 'Permanent', color: 'info' },
  302: { label: 'Temporary', color: 'warning' },
  307: { label: 'Temporary', color: 'warning' },
  410: { label: 'Gone', color: 'error' },
}

// ── Add / edit ───────────────────────────────────────────────────────────────
const editing = ref<string | null>(null)
const form = reactive({ from: '', to: '', statusCode: 301 as RedirectStatusCode })
const formError = ref('')
const saving = ref(false)

function resetForm() {
  editing.value = null
  form.from = ''
  form.to = ''
  form.statusCode = 301
  formError.value = ''
}

function startEdit(r: AdminRedirect) {
  editing.value = r.id
  form.from = r.from
  form.to = r.to
  form.statusCode = r.statusCode as RedirectStatusCode
  formError.value = ''
}

async function submit() {
  formError.value = ''
  if (!form.from.startsWith('/')) {
    formError.value = '"From" path must start with /'
    return
  }
  if (form.statusCode !== 410 && !form.to) {
    formError.value = '"To" is required (or choose 410 Gone)'
    return
  }
  saving.value = true
  // Not useAdminAction(): a failure is shown next to the form fields, not as a toast.
  try {
    const body = { from: form.from, to: form.statusCode === 410 ? '' : form.to, statusCode: form.statusCode }
    if (editing.value) {
      const url: string = `/api/v1/redirects/${editing.value}`
      await $fetch(url, { method: 'PATCH', body })
      toast.add({ title: 'Redirect updated', color: 'success' })
    } else {
      await $fetch('/api/v1/redirects', { method: 'POST', body })
      toast.add({ title: 'Redirect added', color: 'success' })
    }
    resetForm()
    await refreshRedirects()
  } catch (e: unknown) {
    formError.value = getErrorMessage(e, 'Failed to save redirect')
  } finally {
    saving.value = false
  }
}

async function deleteRedirect(r: AdminRedirect) {
  const ok = await confirm({
    title: `Delete redirect from "${r.from}"?`,
    description: r.to ? `Visitors hitting ${r.from} will no longer be redirected to ${r.to}.` : `Visitors hitting ${r.from} will no longer receive a 410 Gone response.`,
    confirmLabel: 'Delete',
    color: 'error',
  })
  if (!ok) return
  const url: string = `/api/v1/redirects/${r.id}`
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'DELETE' })
    if (editing.value === r.id) resetForm()
    await refreshRedirects()
  }, { successTitle: 'Redirect deleted', errorTitle: "Couldn't delete redirect", key: `delete:${r.id}` })
}

function exportCsv() {
  const all = redirectData.value?.redirects ?? []
  if (!all.length) return
  const esc = (v: string | number) => {
    const s = String(v)
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
  }
  const lines = ['from,to,status', ...all.map(r => [esc(r.from), esc(r.to), esc(r.statusCode)].join(','))]
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'redirects.csv'
  a.click()
  URL.revokeObjectURL(url)
}

function makeRedirectFrom404(entry: NotFoundEntry) {
  editing.value = null
  form.from = entry.path
  form.to = ''
  form.statusCode = 301
  formError.value = ''
  formCard.value?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

async function dismiss404(path: string) {
  const url: string = '/api/v1/redirects'
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'POST', body: { action: 'dismiss-404', path } })
    await refreshRedirects()
  }, { errorTitle: "Couldn't dismiss 404 entry", key: `dismiss:${path}` })
}

async function clear404Log() {
  const ok = await confirm({
    title: 'Clear the 404 log?',
    description: 'This removes all recorded missing URLs. New 404 hits will continue to be logged.',
    confirmLabel: 'Clear log',
  })
  if (!ok) return
  const url: string = '/api/v1/redirects'
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'POST', body: { action: 'clear-404' } })
    await refreshRedirects()
  }, { successTitle: '404 log cleared', errorTitle: "Couldn't clear 404 log", key: 'clear404' })
}

// ── Import ───────────────────────────────────────────────────────────────────
const showImport = ref(false)
const importText = ref('')
const importOverwrite = ref(false)
const importing = computed(() => isRunning('import'))
const importResult = ref<RedirectImportResult | null>(null)

async function onImportFile(e: Event) {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (file) importText.value = await file.text()
}

async function runImport() {
  importResult.value = null
  await run(async () => {
    const result = await $fetch<RedirectImportResult>('/api/v1/redirects/import', {
      method: 'POST',
      body: { csv: importText.value, overwrite: importOverwrite.value },
    })
    importResult.value = result
    await refreshRedirects()
    return result
  }, { successTitle: r => `Imported ${r.created} new, ${r.updated} updated`, errorTitle: "Couldn't import redirects", key: 'import' })
}

const columns = [
  { accessorKey: 'from', header: 'From' },
  { accessorKey: 'to', header: 'To' },
  { accessorKey: 'statusCode', header: 'Type' },
  { accessorKey: 'hitCount', header: 'Usage' },
  { id: 'actions', header: actionsHeader },
]

const notFoundColumns = [
  { accessorKey: 'path', header: 'Missing path' },
  { accessorKey: 'hits', header: 'Hits' },
  { accessorKey: 'lastSeenAt', header: 'Last seen' },
  { id: 'actions', header: actionsHeader },
]
</script>

<template>
  <div class="space-y-4">
    <!-- Add / edit form -->
    <div ref="formCard">
      <UCard>
      <template #header>
        <div class="flex items-center justify-between gap-3">
          <div>
            <p class="text-sm font-semibold text-gray-900 dark:text-white">{{ editing ? 'Edit redirect' : 'Add redirect' }}</p>
            <p class="text-xs text-gray-400 mt-0.5">Matched case-insensitively, ignoring trailing slashes and query strings (which are passed on). Use <code>*</code> for wildcards (e.g. <code>/old-blog/*</code> → <code>/blog/*</code> or <code>/blog/$1</code>). Renaming a published page's slug adds its redirect automatically.</p>
          </div>
          <div class="flex items-center gap-2">
            <UButton v-if="redirectData?.redirects.length" size="sm" variant="outline" icon="i-lucide-download" @click="exportCsv">Export CSV</UButton>
            <UButton size="sm" variant="outline" icon="i-lucide-upload" @click="showImport = true">Import CSV</UButton>
          </div>
        </div>
      </template>
      <div class="space-y-3">
        <div class="grid grid-cols-1 md:grid-cols-5 gap-3 items-end">
          <UFormField label="From path" class="md:col-span-2">
            <UInput v-model="form.from" placeholder="/old-page" class="w-full font-mono text-sm" />
          </UFormField>
          <UFormField label="To" class="md:col-span-2">
            <UInput
              v-model="form.to"
              :disabled="form.statusCode === 410"
              :placeholder="form.statusCode === 410 ? 'No destination — page is gone' : '/new-page or https://example.com'"
              class="w-full font-mono text-sm"
            />
          </UFormField>
          <UFormField label="Type">
            <USelect v-model="form.statusCode" :items="statusOptions" class="w-full" />
          </UFormField>
        </div>
        <UAlert v-if="formError" color="error" variant="soft" :description="formError" />
      </div>
      <template #footer>
        <div class="flex justify-end gap-2">
          <UButton v-if="editing" variant="ghost" color="neutral" @click="resetForm">Cancel</UButton>
          <UButton :loading="saving" :icon="editing ? 'i-lucide-check' : 'i-lucide-plus'" @click="submit">
            {{ editing ? 'Save redirect' : 'Add redirect' }}
          </UButton>
        </div>
      </template>
      </UCard>
    </div>

    <!-- Redirect list -->
    <UCard>
      <template #header>
        <div class="flex items-center justify-between gap-3">
          <div>
            <p class="text-sm font-semibold text-gray-900 dark:text-white">Active redirects</p>
            <p class="text-xs text-gray-400 mt-0.5">{{ redirectData?.redirects.length ?? 0 }} redirect{{ redirectData?.redirects.length === 1 ? '' : 's' }}</p>
          </div>
          <UInput v-model="search" icon="i-lucide-search" placeholder="Filter…" size="sm" class="w-48" />
        </div>
      </template>

      <div v-if="!redirects.length" class="text-center py-10 text-gray-400">
        <UIcon name="i-lucide-arrow-right-left" class="w-8 h-8 mx-auto mb-2 opacity-40" />
        <p class="text-sm">{{ search ? 'No matching redirects' : 'No redirects yet' }}</p>
      </div>

      <UTable
        v-else
        :data="redirects"
        :columns="columns"
      >
        <template #from-cell="{ row }">
          <code class="text-xs bg-gray-100 dark:bg-gray-800 px-1.5 py-0.5 rounded">{{ row.original.from }}</code>
        </template>
        <template #to-cell="{ row }">
          <code v-if="row.original.to" class="text-xs text-primary-600 dark:text-primary-400">{{ row.original.to }}</code>
          <span v-else class="text-xs text-gray-400">—</span>
        </template>
        <template #statusCode-cell="{ row }">
          <UBadge
            :color="STATUS_BADGE[row.original.statusCode as RedirectStatusCode]?.color ?? 'neutral'"
            variant="soft"
            size="sm"
          >
            {{ row.original.statusCode }} {{ STATUS_BADGE[row.original.statusCode as RedirectStatusCode]?.label }}
          </UBadge>
        </template>
        <template #hitCount-cell="{ row }">
          <div class="text-xs tabular-nums">
            <span class="font-medium text-gray-700 dark:text-gray-300">{{ (row.original.hitCount ?? 0).toLocaleString() }}</span>
            <span v-if="row.original.lastUsedAt" class="block text-gray-400">{{ formatLocalDate(row.original.lastUsedAt) }}</span>
            <span v-else class="block text-gray-400">Never</span>
          </div>
        </template>
        <template #actions-cell="{ row }">
          <div class="flex justify-end gap-1">
            <UButton
              variant="ghost"
              size="xs"
              icon="i-lucide-pencil"
              aria-label="Edit redirect"
              @click="startEdit(row.original)"
            />
            <UButton
              variant="ghost"
              color="error"
              size="xs"
              icon="i-lucide-trash-2"
              aria-label="Delete redirect"
              :loading="isRunning(`delete:${row.original.id}`)"
              @click="deleteRedirect(row.original)"
            />
          </div>
        </template>
      </UTable>
    </UCard>

    <!-- 404 Not Found log -->
    <UCard>
      <template #header>
        <div class="flex items-center justify-between gap-3">
          <div>
            <p class="text-sm font-semibold text-gray-900 dark:text-white">404 log</p>
            <p class="text-xs text-gray-400 mt-0.5">Missing pages visitors tried to open. Turn frequent 404s into redirects so people and search engines land in the right place.</p>
          </div>
          <UButton
            v-if="notFoundLogs.length"
            size="xs"
            variant="ghost"
            color="error"
            icon="i-lucide-trash-2"
            :loading="isRunning('clear404')"
            @click="clear404Log"
          >
            Clear log
          </UButton>
        </div>
      </template>

      <div v-if="!notFoundLogs.length" class="text-center py-8 text-gray-400">
        <UIcon name="i-lucide-file-question" class="w-8 h-8 mx-auto mb-2 opacity-40" />
        <p class="text-sm">No 404s recorded yet</p>
      </div>

      <UTable v-else :data="notFoundLogs" :columns="notFoundColumns">
        <template #path-cell="{ row }">
          <div class="space-y-0.5">
            <code class="text-xs bg-gray-100 dark:bg-gray-800 px-1.5 py-0.5 rounded">{{ row.original.path }}</code>
            <p v-if="row.original.lastReferer" class="text-[11px] text-gray-400 truncate max-w-xs" :title="row.original.lastReferer">
              from {{ row.original.lastReferer }}
            </p>
          </div>
        </template>
        <template #hits-cell="{ row }">
          <UBadge :label="String(row.original.hits)" variant="subtle" color="neutral" size="sm" />
        </template>
        <template #lastSeenAt-cell="{ row }">
          <span class="text-xs text-gray-500">{{ formatLocalDateTime(row.original.lastSeenAt) }}</span>
        </template>
        <template #actions-cell="{ row }">
          <div class="flex justify-end gap-1">
            <UButton
              size="xs"
              variant="soft"
              icon="i-lucide-arrow-right-left"
              @click="makeRedirectFrom404(row.original)"
            >
              Make redirect
            </UButton>
            <UButton
              size="xs"
              variant="ghost"
              color="neutral"
              icon="i-lucide-x"
              aria-label="Dismiss 404"
              :loading="isRunning(`dismiss:${row.original.path}`)"
              @click="dismiss404(row.original.path)"
            />
          </div>
        </template>
      </UTable>
    </UCard>

    <UModal v-model:open="showImport" title="Import redirects">
      <template #body>
        <div class="space-y-3">
          <p class="text-xs text-gray-500">One redirect per line: <code>from,to[,status]</code>. Status defaults to 301 (410 when there's no destination). A header row and <code>#</code> comments are ignored; tab-separated works too.</p>
          <input type="file" accept=".csv,.tsv,.txt,text/csv" class="text-xs" @change="onImportFile">
          <UTextarea v-model="importText" :rows="8" class="w-full font-mono text-xs" placeholder="/old-page,/new-page&#10;/blog/2019/post,/post,301&#10;/discontinued,,410" />
          <UCheckbox v-model="importOverwrite" label="Replace existing redirects with the same source path" />
          <div v-if="importResult" class="text-xs space-y-1">
            <p class="text-gray-600 dark:text-gray-300">{{ importResult.created }} created · {{ importResult.updated }} updated · {{ importResult.skipped }} unchanged</p>
            <ul v-if="importResult.errors.length" class="text-red-500 max-h-32 overflow-y-auto">
              <li v-for="err in importResult.errors" :key="err.line">Line {{ err.line }}: {{ err.message }}</li>
            </ul>
          </div>
        </div>
      </template>
      <template #footer>
        <div class="flex justify-end gap-2 w-full">
          <UButton variant="ghost" color="neutral" @click="showImport = false">Close</UButton>
          <UButton :loading="importing" :disabled="!importText.trim()" icon="i-lucide-upload" @click="runImport">Import</UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>

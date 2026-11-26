<script setup lang="ts">
import type { EmailUsageReport } from '#shared/lib/super-admin-types'
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Email log' })

const ALL_SITES = '__all__'
const statusFilter = ref<'all' | 'sent' | 'failed'>('all')
const siteFilter = ref(ALL_SITES)
const search = ref('')
const debouncedSearch = ref('')
let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(search, (value) => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { debouncedSearch.value = value }, 300)
})
const page = ref(1)
watch([statusFilter, siteFilter, debouncedSearch], () => { page.value = 1 })

const { data, pending, error, refresh } = await useFetch<EmailUsageReport>('/api/v1/admin/email-usage', {
  query: computed(() => ({
    status: statusFilter.value,
    siteId: siteFilter.value === ALL_SITES ? undefined : siteFilter.value,
    q: debouncedSearch.value || undefined,
    page: page.value,
  })),
  watch: [statusFilter, siteFilter, debouncedSearch, page],
})

const statusOptions = [
  { label: 'All sends', value: 'all' },
  { label: 'Successful only', value: 'sent' },
  { label: 'Failed only', value: 'failed' },
]

const siteOptions = computed(() => [
  { label: 'All sites', value: ALL_SITES },
  ...(data.value?.sites ?? [])
    .filter(s => s.siteId)
    .map(s => ({ label: s.siteName || s.domain || s.siteId!, value: s.siteId! })),
])

const totalPages = computed(() => Math.max(1, Math.ceil((data.value?.total ?? 0) / (data.value?.limit ?? 50))))

const totals = computed(() => (data.value?.sites ?? []).reduce(
  (t, s) => ({ sent: t.sent + s.sent30d, failed: t.failed + s.failed30d, cloudflare: t.cloudflare + s.cloudflare30d }),
  { sent: 0, failed: 0, cloudflare: 0 },
))

const columns = [
  { accessorKey: 'siteName', header: 'Site' },
  { accessorKey: 'sent24h', header: 'Sent (24h)' },
  { accessorKey: 'sent30d', header: 'Sent (30d)' },
  { accessorKey: 'cloudflare30d', header: 'Via Cloudflare (30d)' },
  { accessorKey: 'failed30d', header: 'Failed (30d)' },
]
</script>

<template>
  <div class="max-w-5xl mx-auto space-y-6">
    <div class="flex items-end justify-between gap-3">
      <div>
        <h1 class="text-2xl font-bold text-gray-900 dark:text-white">Email log</h1>
        <p class="text-sm text-gray-500 mt-0.5">Outbound email across every site, from NuxFlow's own send log</p>
      </div>
      <UButton variant="ghost" icon="i-lucide-refresh-cw" :loading="pending" @click="() => refresh()">Refresh</UButton>
    </div>

    <UAlert v-if="error" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(error, 'Could not load email usage')" />

    <template v-else-if="data">
      <div class="grid gap-4 sm:grid-cols-3">
        <UCard>
          <p class="text-xs text-gray-500">Sent, last 30 days</p>
          <p class="text-2xl font-semibold text-gray-900 dark:text-white mt-1">{{ totals.sent.toLocaleString() }}</p>
        </UCard>
        <UCard>
          <p class="text-xs text-gray-500">Through Cloudflare Email</p>
          <p class="text-2xl font-semibold text-gray-900 dark:text-white mt-1">{{ totals.cloudflare.toLocaleString() }}</p>
          <p class="text-xs text-gray-400 mt-1">3,000/month included per account, then $0.35 per 1,000</p>
        </UCard>
        <UCard>
          <p class="text-xs text-gray-500">Failed, last 30 days</p>
          <p class="text-2xl font-semibold mt-1" :class="totals.failed ? 'text-red-600 dark:text-red-400' : 'text-gray-900 dark:text-white'">{{ totals.failed.toLocaleString() }}</p>
        </UCard>
      </div>

      <UAlert
        color="info"
        variant="soft"
        icon="i-lucide-info"
        description="Cloudflare's sending quota and daily limit are per Cloudflare account — shared by every site on this deployment. These counts are what NuxFlow attempted; Cloudflare's own figures are under Email Service → Analytics in the dashboard. Cloudflare Email is for transactional mail only (no newsletters or bulk sends)."
      />
      <UAlert
        v-if="!data.sendingBindingPresent"
        color="warning"
        variant="soft"
        icon="i-lucide-triangle-alert"
        description="No send_email binding named EMAIL is present, so sites set to the Cloudflare provider can't send. Add [[send_email]] name = &quot;EMAIL&quot; to wrangler.toml and redeploy."
      />

      <UAlert
        v-for="pe in data.poolErrors ?? []"
        :key="pe.pool"
        color="warning"
        variant="soft"
        icon="i-lucide-triangle-alert"
        :title="`Pool ${pe.pool} could not be reached`"
        :description="pe.error"
      />

      <UCard>
        <template #header><p class="text-sm font-semibold text-gray-900 dark:text-white">By site</p></template>
        <UTable :data="data.sites" :columns="columns">
          <template #siteName-cell="{ row }">
            <div class="flex items-center gap-1.5">
              <p class="font-medium">{{ row.original.siteName ?? 'Deleted site' }}</p>
              <UBadge v-if="row.original.poolId" size="xs" variant="subtle" color="neutral">{{ row.original.poolId }}</UBadge>
            </div>
            <p class="text-xs text-gray-400">{{ row.original.domain }}</p>
          </template>
          <template #failed30d-cell="{ row }">
            <span :class="row.original.failed30d ? 'text-red-600 dark:text-red-400 font-medium' : ''">{{ row.original.failed30d }}</span>
          </template>
        </UTable>
        <p v-if="!data.sites.length" class="text-sm text-gray-400 py-4">No email sent in the last 30 days.</p>
      </UCard>

      <UCard>
        <template #header>
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p class="text-sm font-semibold text-gray-900 dark:text-white">Send log (last 30 days)</p>
              <p class="text-xs text-gray-400 mt-0.5">{{ (data.total ?? 0).toLocaleString() }} matching {{ data.total === 1 ? 'entry' : 'entries' }}</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <UInput v-model="search" icon="i-lucide-search" placeholder="Search recipient or subject…" size="sm" class="w-56" />
              <USelect v-model="statusFilter" :items="statusOptions" size="sm" class="w-36" aria-label="Status" />
              <USelect v-if="siteOptions.length > 2" v-model="siteFilter" :items="siteOptions" size="sm" class="w-44" aria-label="Site" />
            </div>
          </div>
        </template>
        <p v-if="!data.logs.length" class="text-sm text-gray-400 py-4">No matching emails in the last 30 days.</p>
        <ul v-else class="divide-y divide-gray-100 dark:divide-gray-800">
          <li v-for="entry in data.logs" :key="entry.id" class="py-3 space-y-1">
            <div class="flex flex-wrap items-center justify-between gap-2 text-sm">
              <div class="flex items-center gap-2 min-w-0">
                <UBadge :color="entry.status === 'sent' ? 'success' : 'error'" variant="soft" size="xs">{{ entry.status === 'sent' ? 'Sent' : 'Failed' }}</UBadge>
                <p class="font-medium text-gray-900 dark:text-white break-all">{{ entry.subject }}</p>
              </div>
              <span class="text-xs text-gray-400 shrink-0">{{ formatLocalDateTime(entry.createdAt) }}</span>
            </div>
            <p class="text-xs text-gray-500 break-all">{{ entry.siteName ?? 'Deleted site' }} · {{ entry.category }} · {{ entry.provider }} · to {{ entry.toAddress }}</p>
            <p v-if="entry.error" class="text-xs text-red-600 dark:text-red-400 break-words">{{ entry.error }}</p>
          </li>
        </ul>
        <div v-if="totalPages > 1" class="flex items-center justify-between pt-4 mt-4 border-t border-gray-100 dark:border-gray-800 text-sm text-gray-500">
          <UButton size="xs" variant="ghost" icon="i-lucide-chevron-left" :disabled="page <= 1" @click="page--">Newer</UButton>
          <span>Page {{ page }} of {{ totalPages }}</span>
          <UButton size="xs" variant="ghost" trailing-icon="i-lucide-chevron-right" :disabled="page >= totalPages" @click="page++">Older</UButton>
        </div>
      </UCard>
    </template>
  </div>
</template>

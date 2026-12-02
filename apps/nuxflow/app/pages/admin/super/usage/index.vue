<script setup lang="ts">
import { USAGE_EVENT_METRICS } from '#shared/lib/usage-metrics'
import type { SiteMonthlyUsage, SiteUsageSeries, UsageReport } from '#shared/lib/super-admin-types'
import type { UsageMetric } from '#shared/lib/usage-metrics'
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Usage' })

const METRICS: { key: UsageMetric; label: string; hint: string; bytes?: boolean }[] = [
  { key: 'views', label: 'Views', hint: 'Public page requests, cached or not' },
  { key: 'renders', label: 'Renders', hint: 'Pages built by the server — the best stand-in for CPU time' },
  { key: 'api', label: 'API', hint: 'Requests to the site’s /api routes' },
  { key: 'ai_calls', label: 'AI calls', hint: 'Every AI call: text, image, transcription and speech, whoever pays' },
  { key: 'ai_credits', label: 'AI credits', hint: 'AI you pay for (Workers AI) that the site’s team used, weighted by cost. Sites’ own API keys aren’t counted' },
  { key: 'ai_visitor_credits', label: 'Visitor AI', hint: 'AI you pay for that visitors, incoming mail and plugins set off: listen, spam checks, inbox sorting, smart search, plugin AI' },
  { key: 'ai_chat_credits', label: 'Chat AI', hint: 'AI you pay for that the website chatbot used: answers, and learning the site’s pages' },
  { key: 'emails', label: 'Emails', hint: 'Recipients a provider accepted' },
  { key: 'inbound_emails', label: 'Received', hint: 'Emails received at the site’s own addresses' },
  { key: 'plugin_calls', label: 'Plugin calls', hint: 'Requests and events handled by plugins (each runs a Dynamic Worker)' },
  { key: 'video_minutes_viewed', label: 'Video watched', hint: 'Minutes of video in your Cloudflare Stream account watched (hourly, from Stream’s analytics)' },
  { key: 'storage_bytes', label: 'Storage', hint: 'Media library plus email kept in R2 (nightly)', bytes: true },
  { key: 'content_items', label: 'Pages', hint: 'Pages, posts and other content (nightly)' },
  { key: 'team_members', label: 'Team', hint: 'Viewer role and above, not counting super admins (nightly)' },
  { key: 'site_members', label: 'Members', hint: 'Member role (nightly)' },
  { key: 'plugins', label: 'Plugins', hint: 'Installed plugins (nightly)' },
  { key: 'database_bytes', label: 'Database', hint: 'Approximate share of the shared D1 database (nightly)', bytes: true },
]
// Counted ones (summed over the month), from the shared list — not a position in METRICS,
// which left the 11th, video minutes watched, treated as a nightly snapshot.
const EVENT_METRICS = METRICS.filter(m => (USAGE_EVENT_METRICS as readonly string[]).includes(m.key))

const month = ref(new Date().toISOString().slice(0, 7))
const { data, pending, error, refresh } = await useFetch<UsageReport>('/api/v1/admin/usage', { query: { month } })

const sortKey = ref<UsageMetric | 'name'>('views')
const sortDesc = ref(true)
const search = ref('')
const poolFilter = ref<string>('all')
const onlyHighUsage = ref(false)

function sortBy(key: UsageMetric | 'name') {
  if (sortKey.value === key) sortDesc.value = !sortDesc.value
  else { sortKey.value = key; sortDesc.value = key !== 'name' }
}

const poolOptions = computed(() => {
  const ids = new Set<string>()
  for (const s of data.value?.sites ?? []) {
    if (s.poolId) ids.add(s.poolId)
  }
  return [
    { label: 'All pools', value: 'all' },
    { label: 'Control plane', value: 'local' },
    ...[...ids].sort().map(id => ({ label: `Pool: ${id}`, value: id })),
  ]
})

const rows = computed(() => {
  const q = search.value.trim().toLowerCase()
  const list = (data.value?.sites ?? []).filter((s) => {
    if (poolFilter.value === 'local' && s.poolId !== null) return false
    if (poolFilter.value !== 'all' && poolFilter.value !== 'local' && s.poolId !== poolFilter.value) return false
    if (onlyHighUsage.value && (s.maxPct ?? 0) < 80) return false
    if (q && !s.name.toLowerCase().includes(q) && !s.domain.toLowerCase().includes(q)) return false
    return true
  })
  const dir = sortDesc.value ? -1 : 1
  return [...list].sort((a, b) => sortKey.value === 'name'
    ? dir * a.name.localeCompare(b.name)
    : dir * (a.usage[sortKey.value] - b.usage[sortKey.value]))
})

const totals = computed(() => Object.fromEntries(EVENT_METRICS.map(m => [
  m.key, rows.value.reduce((sum, s) => sum + s.usage[m.key], 0),
])) as Record<UsageMetric, number>)

function exportCsv() {
  const headers = ['Site', 'Domain', 'Pool', 'Plan', 'Peak %', ...METRICS.map(m => m.label)]
  const esc = (v: unknown) => `"${String(v ?? '').replace(/"/g, '""')}"`
  const lines = [
    headers.map(esc).join(','),
    ...rows.value.map(s => [
      s.name,
      s.domain,
      s.poolId ?? 'control-plane',
      s.planName ?? '',
      s.maxPct ?? '',
      ...METRICS.map(m => s.usage[m.key] ?? 0),
    ].map(esc).join(',')),
  ]
  const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `nuxflow-usage-${month.value}.csv`
  a.click()
  URL.revokeObjectURL(url)
}

function format(value: number | null | undefined, bytes?: boolean): string {
  if (value === null || value === undefined) return '—'
  return bytes ? formatBytes(value) : value.toLocaleString()
}

// Nightly totals show — until the first snapshot has been taken for the site.
function cell(site: SiteMonthlyUsage, metric: typeof METRICS[number]): string {
  if (!site.snapshotDay && !EVENT_METRICS.includes(metric)) return '—'
  return format(site.usage[metric.key], metric.bytes)
}

// ── One site's 30-day trend ──────────────────────────────────────────────────
const selectedSiteId = ref<string | null>(null)
const trend = ref<SiteUsageSeries | null>(null)
const trendError = ref<string | null>(null)
const trendLoading = ref(false)

async function showTrend(siteId: string) {
  if (selectedSiteId.value === siteId) {
    selectedSiteId.value = null
    return
  }
  selectedSiteId.value = siteId
  trend.value = null
  trendError.value = null
  trendLoading.value = true
  try {
    const url: string = `/api/v1/admin/usage/${siteId}`
    trend.value = await $fetch<SiteUsageSeries>(url, { query: { days: 30 } })
  } catch (err) {
    trendError.value = getErrorMessage(err, 'Could not load this site’s trend')
  } finally {
    trendLoading.value = false
  }
}

const CHART_W = 300
const CHART_H = 64
const BAR_GAP = 2
function bars(values: (number | null)[]) {
  const max = Math.max(1, ...values.map(v => v ?? 0))
  const width = (CHART_W - BAR_GAP * (values.length - 1)) / values.length
  return values.map((v, i) => {
    const h = v ? Math.max(2, (v / max) * CHART_H) : 0
    return { x: i * (width + BAR_GAP), y: CHART_H - h, w: width, h, value: v ?? 0 }
  })
}
const hovered = ref<{ metric: UsageMetric; index: number } | null>(null)
</script>

<template>
  <AdminPage
    title="Usage"
    description="What each site uses, per calendar month (UTC)."
    width="wide"
  >
    <template #actions>
      <UInput v-model="month" type="month" aria-label="Month" size="sm" />
      <UButton variant="outline" color="neutral" size="sm" icon="i-lucide-download" :disabled="!rows.length" @click="exportCsv">Export CSV</UButton>
      <UButton variant="ghost" color="neutral" size="sm" icon="i-lucide-refresh-cw" :loading="pending" @click="() => refresh()">Refresh</UButton>
    </template>

    <UAlert v-if="error" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(error, 'Could not load usage')" />

    <template v-else-if="data">
      <UAlert
        v-if="data.unreachablePools?.length"
        color="warning"
        variant="soft"
        icon="i-lucide-triangle-alert"
        :description="`Couldn't reach ${data.unreachablePools.join(', ')}, so their sites aren't counted here. See Super Admin → Pools.`"
      />
      <div class="grid gap-4 grid-cols-2 sm:grid-cols-3 lg:grid-cols-6">
        <UCard v-for="m in EVENT_METRICS" :key="m.key">
          <p class="text-xs text-gray-500">{{ m.label }}</p>
          <p class="text-2xl font-semibold text-gray-900 dark:text-white mt-1">{{ format(totals[m.key]) }}</p>
        </UCard>
      </div>

      <UCard>
        <template #header>
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p class="text-sm font-semibold text-gray-900 dark:text-white">By site</p>
              <p class="text-xs text-gray-500 mt-0.5">Select a site to see its last 30 days. Snapshots updated nightly at 02:00 UTC.</p>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <UInput v-model="search" icon="i-lucide-search" placeholder="Filter sites…" size="xs" class="w-48" aria-label="Filter sites" />
              <USelect v-if="poolOptions.length > 2" v-model="poolFilter" :items="poolOptions" size="xs" class="w-40" aria-label="Pool filter" />
              <UCheckbox v-model="onlyHighUsage" label="≥80% limit" />
            </div>
          </div>
        </template>
        <div class="overflow-x-auto">
          <table class="w-full text-sm">
            <thead>
              <tr class="text-left text-xs text-gray-500 border-b border-gray-100 dark:border-gray-800">
                <th class="py-2 pr-3 font-medium">
                  <button type="button" class="inline-flex items-center gap-1 hover:text-gray-900 dark:hover:text-white" @click="sortBy('name')">
                    Site
                    <UIcon v-if="sortKey === 'name'" :name="sortDesc ? 'i-lucide-arrow-down' : 'i-lucide-arrow-up'" class="size-3" />
                  </button>
                </th>
                <th v-for="m in METRICS" :key="m.key" class="py-2 px-2 font-medium text-right whitespace-nowrap" :title="m.hint" :aria-sort="sortKey === m.key ? (sortDesc ? 'descending' : 'ascending') : 'none'">
                  <button type="button" class="inline-flex items-center gap-1 hover:text-gray-900 dark:hover:text-white" @click="sortBy(m.key)">
                    {{ m.label }}
                    <UIcon v-if="sortKey === m.key" :name="sortDesc ? 'i-lucide-arrow-down' : 'i-lucide-arrow-up'" class="size-3" />
                  </button>
                </th>
              </tr>
            </thead>
            <tbody>
              <template v-for="site in rows" :key="site.id">
                <tr class="border-b border-gray-50 dark:border-gray-900" :class="selectedSiteId === site.id ? 'bg-gray-50 dark:bg-gray-900' : ''">
                  <td class="py-2 pr-3">
                    <button type="button" class="text-left" :aria-expanded="selectedSiteId === site.id" @click="showTrend(site.id)">
                      <span class="font-medium text-gray-900 dark:text-white hover:underline">{{ site.name }}</span>
                      <UBadge v-if="site.isPrimary" size="sm" variant="subtle" class="ml-1">Primary</UBadge>
                      <UBadge v-if="site.planName" size="sm" color="primary" variant="subtle" class="ml-1 whitespace-nowrap">{{ site.planName }}</UBadge>
                      <UBadge v-if="site.maxPct != null && site.maxPct >= 80" size="sm" :color="site.maxPct >= 100 ? 'error' : 'warning'" variant="subtle" class="ml-1 whitespace-nowrap">{{ site.maxPct }}%</UBadge>
                      <UBadge v-if="site.poolId" size="sm" color="neutral" variant="outline" class="ml-1 whitespace-nowrap">Pool: {{ site.poolId }}</UBadge>
                      <UBadge v-if="site.status !== 'active'" size="sm" color="warning" variant="subtle" class="ml-1">{{ site.status }}</UBadge>
                      <span class="block text-xs text-gray-400">{{ site.domain }}</span>
                    </button>
                  </td>
                  <td v-for="m in METRICS" :key="m.key" class="py-2 px-2 text-right tabular-nums text-gray-700 dark:text-gray-300">
                    {{ cell(site, m) }}
                  </td>
                </tr>
                <tr v-if="selectedSiteId === site.id">
                  <td :colspan="METRICS.length + 1" class="py-4 px-1">
                    <p v-if="trendLoading" class="text-sm text-gray-400">Loading…</p>
                    <p v-else-if="trendError" class="text-sm text-red-600 dark:text-red-400">{{ trendError }}</p>
                    <div v-else-if="trend" class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                      <figure v-for="m in EVENT_METRICS" :key="m.key" class="space-y-1">
                        <figcaption class="flex items-baseline justify-between text-xs">
                          <span class="font-medium text-gray-700 dark:text-gray-300">{{ m.label }}, last 30 days</span>
                          <span class="tabular-nums text-gray-500">
                            <template v-if="hovered?.metric === m.key">
                              {{ trend.days[hovered.index] }}: {{ format(trend.series[m.key][hovered.index]) }}
                            </template>
                            <template v-else>{{ format(trend.series[m.key].reduce<number>((s, v) => s + (v ?? 0), 0)) }} total</template>
                          </span>
                        </figcaption>
                        <svg
                          :viewBox="`0 0 ${CHART_W} ${CHART_H}`"
                          class="w-full h-16 text-primary"
                          role="img"
                          :aria-label="`${m.label} per day for ${trend.site.name}, ${trend.days[0]} to ${trend.days.at(-1)}`"
                          @mouseleave="hovered = null"
                        >
                          <line :x1="0" :x2="CHART_W" :y1="CHART_H - 0.5" :y2="CHART_H - 0.5" class="stroke-gray-200 dark:stroke-gray-700" />
                          <g v-for="(b, i) in bars(trend.series[m.key])" :key="i" @mouseenter="hovered = { metric: m.key, index: i }">
                            <!-- Hit target: the whole day's column, not just the bar. -->
                            <rect :x="b.x" y="0" :width="b.w + BAR_GAP" :height="CHART_H" fill="transparent" />
                            <rect
                              v-if="b.h"
                              :x="b.x" :y="b.y" :width="b.w" :height="b.h" rx="1.5"
                              fill="currentColor"
                              :opacity="hovered && (hovered.metric !== m.key || hovered.index !== i) ? 0.45 : 1"
                            />
                            <title>{{ trend.days[i] }}: {{ format(b.value) }}</title>
                          </g>
                        </svg>
                      </figure>
                    </div>
                  </td>
                </tr>
              </template>
            </tbody>
          </table>
        </div>
      </UCard>

      <p class="text-xs text-gray-400">
        Views, renders, API requests, AI calls and emails are counted as they happen and can lag by about a minute.
        Storage, pages, team, members and plugins are totals taken each night at 3 AM UTC
        (— means no total has been taken yet). CPU time can't be measured from inside the Worker; renders are the stand-in.
      </p>
    </template>
  </AdminPage>
</template>

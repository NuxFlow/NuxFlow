<script setup lang="ts">
import { formatCollectAt } from '#shared/lib/shop-collection'
import { formatMoney, fromMinorUnits, toMinorUnits } from '#shared/lib/money'
import { useAdminAccessState } from '~/composables/useAdminAccess'
import { roleAtLeast } from '~/utils/admin-nav'
import type { AdminCustomerList, AdminOrderDetail, AdminOrderList, AdminOrderSummary, AdminSalesSummary, OrderLineKind, OrderStatus } from '#shared/lib/shop-types'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Orders' })

const STATUS: Record<OrderStatus, { label: string; color: 'success' | 'warning' | 'neutral' | 'error' | 'info' }> = {
  pending: { label: 'Awaiting payment', color: 'info' },
  paid: { label: 'Paid', color: 'success' },
  partially_refunded: { label: 'Part refunded', color: 'warning' },
  refunded: { label: 'Refunded', color: 'neutral' },
  expired: { label: 'Not paid', color: 'neutral' },
  cancelled: { label: 'Cancelled', color: 'neutral' },
}

const KIND_LABELS: Record<OrderLineKind, string> = {
  product: 'Product',
  booking: 'Booking',
  appointment: 'Appointment',
  pass: 'Class pass',
  tier: 'Membership',
}

const filterItems = [
  { label: 'Sales', value: 'sales' },
  { label: 'To send', value: 'to-send' },
  { label: 'Everything', value: 'all' },
  { label: 'Paid', value: 'paid' },
  { label: 'Part refunded', value: 'partially_refunded' },
  { label: 'Refunded', value: 'refunded' },
  { label: 'Awaiting payment', value: 'pending' },
  { label: 'Not paid', value: 'expired' },
  { label: 'Cancelled', value: 'cancelled' },
]
const kindItems = [
  { label: 'Anything', value: 'any' },
  ...Object.entries(KIND_LABELS).map(([value, label]) => ({ label, value })),
]

const hydrated = ref(false)
onMounted(() => { hydrated.value = true })

const activeView = ref<'orders' | 'customers' | 'summary'>('orders')
const filter = ref('sales')
const kind = ref('any')
const search = ref('')
const page = ref(1)

const { data, error, refresh, status } = useFetch<AdminOrderList>('/api/v1/orders', {
  query: computed(() => ({
    filter: filter.value,
    kind: kind.value === 'any' ? undefined : kind.value,
    search: search.value || undefined,
    page: page.value,
  })),
  server: false,
  watch: false,
})

const customerSearch = ref('')
const { data: customersData, refresh: refreshCustomers, status: customersStatus } = useFetch<AdminCustomerList>('/api/v1/orders', {
  query: computed(() => ({
    view: 'customers',
    search: customerSearch.value || undefined,
  })),
  server: false,
  watch: false,
})

// ── Summary ───────────────────────────────────────────────────────────────
const summaryDays = ref(30)
const dayItems = [
  { label: 'Last 7 days', value: 7 },
  { label: 'Last 30 days', value: 30 },
  { label: 'Last 90 days', value: 90 },
  { label: 'Last 12 months', value: 365 },
]
const { data: summary, refresh: refreshSummary, status: summaryStatus, error: summaryError } = useFetch<AdminSalesSummary>('/api/v1/orders', {
  query: computed(() => ({ view: 'summary', days: summaryDays.value })),
  server: false,
  immediate: false,
  watch: false,
})
watch(summaryDays, () => refreshSummary())

/** "+12%" against the period before, or null when there's nothing to compare with. */
function change(now: number, before: number): string | null {
  if (before <= 0) return null
  const pct = Math.round(((now - before) / before) * 100)
  return `${pct > 0 ? '+' : ''}${pct}%`
}

watch(activeView, (v) => {
  if (v === 'customers' && !customersData.value) void refreshCustomers()
  if (v === 'summary' && !summary.value) void refreshSummary()
})

const customerColumns = [
  { id: 'customer', header: 'Customer' },
  { id: 'orders', header: 'Orders' },
  { id: 'total', header: 'Net spent' },
  { id: 'lastOrder', header: 'Last order' },
  { id: 'actions', header: actionsHeader },
]

function filterOrdersByCustomer(email: string) {
  search.value = email
  filter.value = 'all'
  page.value = 1
  activeView.value = 'orders'
  void refresh()
}

watch([filter, kind], () => {
  page.value = 1
  refresh()
})
watch(page, () => refresh())

const money = (minor: number, currency: string) => formatMoney(minor, currency)

/** The list as it's filtered now, as a spreadsheet. */
const csvUrl = computed(() => `/api/v1/orders?${new URLSearchParams({
  format: 'csv',
  filter: filter.value,
  ...(kind.value === 'any' ? {} : { kind: kind.value }),
  ...(search.value ? { search: search.value } : {}),
})}`)

// On a phone only order, customer, total and status show, so nothing starts off-screen
// (QA GAP-015); the rest is in the order view.
const wideOnly = { class: { th: 'hidden md:table-cell', td: 'hidden md:table-cell' } }
const columns = [
  { id: 'number', header: 'Order' },
  { id: 'customer', header: 'Customer' },
  { id: 'items', header: 'For', meta: wideOnly },
  { id: 'total', header: 'Total' },
  { id: 'status', header: 'Status' },
  { id: 'date', header: 'Date', meta: wideOnly },
]

/** Paid, with something to post or hand over. */
function hasThingsToSend(order: Pick<AdminOrderSummary, 'status'>, lines: { kind: OrderLineKind; isDigital: boolean }[]): boolean {
  return (order.status === 'paid' || order.status === 'partially_refunded') && lines.some(l => l.kind === 'product' && !l.isDigital)
}

function itemsSummary(order: AdminOrderSummary): string {
  const first = order.lines[0]
  if (!first) return '—'
  const name = first.quantity > 1 ? `${first.name} × ${first.quantity}` : first.name
  return order.lines.length > 1 ? `${name} and ${order.lines.length - 1} more` : name
}

// ── One order ─────────────────────────────────────────────────────────────

const openId = ref<string | null>(null)
const detail = ref<AdminOrderDetail | null>(null)
const detailLoading = ref(false)
const detailError = ref('')
const detailOpen = computed({
  get: () => Boolean(openId.value),
  set: (open) => {
    if (!open) {
      openId.value = null
      detail.value = null
      detailError.value = ''
    }
  },
})

const { run, isRunning } = useAdminAction()
// Editors may handle orders (Admin → Shop); money back and takings stay with admins.
// (The route guard has already loaded it.)
const adminAccess = useAdminAccessState()
const isAdmin = computed(() => Boolean(adminAccess.value?.isSuperAdmin || roleAtLeast(adminAccess.value?.role, 'admin')))

async function loadDetail(id: string) {
  const url: string = `/api/v1/orders?id=${encodeURIComponent(id)}`
  detailLoading.value = true
  detailError.value = ''
  try {
    detail.value = await $fetch<AdminOrderDetail, string>(url)
  }
  catch (err) {
    detail.value = null
    detailError.value = getErrorMessage(err, 'Could not load this order.')
  }
  finally {
    detailLoading.value = false
  }
}

async function openOrder(order: AdminOrderSummary) {
  openId.value = order.id
  detail.value = null
  await loadDetail(order.id)
}

const addressLines = computed(() => {
  const a = detail.value?.order.shippingAddress
  const phone = a?.phone && a.phone !== detail.value?.order.phone ? a.phone : null
  return a ? [a.name, a.line1, a.line2, a.city, a.state, a.postalCode, a.country, phone].filter((p): p is string => Boolean(p)) : []
})

const refundLeft = computed(() => detail.value ? detail.value.order.totalMinor - detail.value.order.refundedMinor : 0)
const canRefund = computed(() => {
  const o = detail.value?.order
  return Boolean(isAdmin.value && o && (o.status === 'paid' || o.status === 'partially_refunded') && o.stripePaymentIntentId && refundLeft.value > 0)
})

const refundOpen = ref(false)
const refundForm = reactive({ amount: 0, reason: '', restock: true })

function startRefund() {
  const o = detail.value?.order
  if (!o) return
  refundForm.amount = fromMinorUnits(refundLeft.value, o.currency)
  refundForm.reason = ''
  refundForm.restock = true
  refundOpen.value = true
}

const refundMinor = computed(() => detail.value ? toMinorUnits(Number(refundForm.amount) || 0, detail.value.order.currency) : 0)
const refundIsFull = computed(() => refundMinor.value >= refundLeft.value)
/** Posted goods on the order, which a full refund can put back in stock. */
const canRestock = computed(() => Boolean(detail.value?.lines.some(l => l.kind === 'product' && !l.isDigital)))

const orderNote = ref('')
watch(detail, (d) => {
  orderNote.value = d?.order.notes ?? ''
})

async function saveNote() {
  const o = detail.value?.order
  if (!o) return
  await run(async () => {
    await $fetch<Record<string, unknown>, string>('/api/v1/orders', { method: 'POST', body: { action: 'save-note', id: o.id, note: orderNote.value || null } })
    await loadDetail(o.id)
  }, { key: 'save-note', successTitle: 'Note saved', errorTitle: 'Couldn\'t save note' })
}

async function resendReceipt() {
  const o = detail.value?.order
  if (!o) return
  await run(async () => {
    await $fetch<Record<string, unknown>, string>('/api/v1/orders', { method: 'POST', body: { action: 'resend-receipt', id: o.id } })
  }, { key: 'resend-receipt', successTitle: `Receipt resent to ${o.email}`, errorTitle: 'Couldn\'t resend receipt' })
}

async function resetDownloads(lineId?: string) {
  const o = detail.value?.order
  if (!o) return
  await run(async () => {
    await $fetch<Record<string, unknown>, string>('/api/v1/orders', { method: 'POST', body: { action: 'reset-downloads', id: o.id, lineId } })
    await loadDetail(o.id)
  }, { key: `reset-dl:${lineId ?? 'all'}`, successTitle: 'Download count reset', errorTitle: 'Couldn\'t reset downloads' })
}

// ── Sending ───────────────────────────────────────────────────────────────

const needsSending = computed(() => Boolean(detail.value && hasThingsToSend(detail.value.order, detail.value.lines)))
async function onSendingChanged() {
  const id = detail.value?.order.id
  if (id) await Promise.all([loadDetail(id), refresh()])
}

async function confirmRefund() {
  const o = detail.value?.order
  if (!o) return
  const amountMinor = refundIsFull.value ? undefined : refundMinor.value
  await run(async () => {
    const restock = refundIsFull.value && canRestock.value && refundForm.restock
    const { order } = await $fetch<{ order: { restocked: number } }, string>('/api/v1/orders', { method: 'POST', body: { action: 'refund', id: o.id, amountMinor, reason: refundForm.reason || undefined, restock } })
    refundOpen.value = false
    await Promise.all([loadDetail(o.id), refresh()])
    return order
  }, {
    key: 'refund',
    successTitle: r => r.restocked ? `Refund sent, and ${r.restocked === 1 ? '1 item' : `${r.restocked} items`} back in stock` : 'Refund sent',
    errorTitle: 'Couldn\'t refund the order',
  })
}
</script>

<template>
  <AdminPage
    title="Orders"
    description="Everything people have paid for on this site: shop orders, bookings, class passes and memberships bought in one go."
    width="wide"
  >
    <template #actions>
      <div class="flex items-center rounded-lg border border-default overflow-hidden text-xs">
        <button
          type="button"
          class="px-3 py-1.5 font-medium transition-colors cursor-pointer"
          :class="activeView === 'orders' ? 'bg-primary text-inverted' : 'text-muted hover:bg-elevated'"
          @click="activeView = 'orders'"
        >
          Orders
        </button>
        <button
          type="button"
          class="px-3 py-1.5 font-medium transition-colors cursor-pointer"
          :class="activeView === 'customers' ? 'bg-primary text-inverted' : 'text-muted hover:bg-elevated'"
          @click="activeView = 'customers'"
        >
          Customers
        </button>
        <button
          v-if="hydrated && isAdmin"
          type="button"
          class="px-3 py-1.5 font-medium transition-colors cursor-pointer"
          :class="activeView === 'summary' ? 'bg-primary text-inverted' : 'text-muted hover:bg-elevated'"
          @click="activeView = 'summary'"
        >
          Summary
        </button>
      </div>
    </template>

    <UAlert v-if="error" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(error, 'Could not load orders')" />

    <UCard v-if="activeView === 'summary'">
      <div class="flex flex-wrap items-end justify-between gap-3 mb-4">
        <p class="text-sm text-gray-500">What was paid in the time chosen, less refunds, compared with the same length of time before.</p>
        <UFormField label="Show"><USelect v-model="summaryDays" :items="dayItems" class="w-44" /></UFormField>
      </div>
      <UAlert v-if="summaryError" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(summaryError, 'Could not load the summary')" />
      <p v-else-if="summaryStatus === 'pending' && !summary" class="text-sm text-gray-500 py-8 text-center">Loading…</p>
      <p v-else-if="summary && !summary.totals.length" class="text-sm text-gray-500 py-8 text-center">Nothing sold in this time.</p>
      <div v-else-if="summary" class="space-y-6">
        <div v-for="t in summary.totals" :key="t.currency" class="grid gap-3 sm:grid-cols-3">
          <div class="rounded-lg border border-default p-4">
            <p class="text-xs text-gray-500">Takings<template v-if="summary.totals.length > 1"> ({{ t.currency }})</template></p>
            <p class="text-2xl font-semibold">{{ money(t.netMinor, t.currency) }}</p>
            <p class="text-xs text-gray-500">
              <template v-if="t.refundedMinor">{{ money(t.grossMinor, t.currency) }} less {{ money(t.refundedMinor, t.currency) }} refunded. </template>
              <template v-if="change(t.netMinor, t.previousNetMinor)">{{ change(t.netMinor, t.previousNetMinor) }} on the {{ summary.days === 365 ? '12 months' : `${summary.days} days` }} before</template>
            </p>
          </div>
          <div class="rounded-lg border border-default p-4">
            <p class="text-xs text-gray-500">Orders</p>
            <p class="text-2xl font-semibold">{{ t.orders }}</p>
            <p class="text-xs text-gray-500">{{ t.previousOrders }} in the time before</p>
          </div>
          <div class="rounded-lg border border-default p-4">
            <p class="text-xs text-gray-500">Average order</p>
            <p class="text-2xl font-semibold">{{ money(t.averageMinor, t.currency) }}</p>
          </div>
        </div>
        <div v-if="summary.bestSellers.length">
          <h2 class="font-semibold mb-2">Best sellers</h2>
          <table class="w-full text-sm">
            <thead><tr class="text-left text-gray-500 border-b border-default"><th class="py-2 font-medium">What</th><th class="py-2 font-medium text-right">Sold</th><th class="py-2 font-medium text-right">Takings</th></tr></thead>
            <tbody>
              <tr v-for="(s, i) in summary.bestSellers" :key="i" class="border-b border-default">
                <td class="py-2">{{ s.name }} <span class="text-xs text-gray-400">{{ KIND_LABELS[s.kind] }}</span></td>
                <td class="py-2 text-right">{{ s.quantity }}</td>
                <td class="py-2 text-right">{{ money(s.totalMinor, s.currency) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </UCard>

    <UCard v-else-if="activeView === 'customers'">
      <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
        <form class="flex gap-2" @submit.prevent="refreshCustomers()">
          <UInput v-model="customerSearch" placeholder="Name or email" aria-label="Search customers" class="w-64" />
          <UButton type="submit" variant="outline" color="neutral">Search</UButton>
        </form>
        <span v-if="customersData" class="text-xs text-gray-500">{{ customersData.total }} customer{{ customersData.total === 1 ? '' : 's' }}</span>
      </div>
      <p v-if="customersData && customersData.customers.length === 0" class="text-sm text-gray-500 dark:text-gray-400 py-8 text-center">No customers yet.</p>
      <UTable v-else :data="customersData?.customers ?? []" :columns="customerColumns" :loading="hydrated && customersStatus === 'pending'">
        <template #customer-cell="{ row }">
          <span class="block font-medium">{{ row.original.name || row.original.email }}</span>
          <span v-if="row.original.name" class="block text-xs text-gray-400">{{ row.original.email }}</span>
        </template>
        <template #orders-cell="{ row }">
          <span class="text-sm">{{ row.original.orderCount }}</span>
        </template>
        <template #total-cell="{ row }">
          <span class="text-sm font-medium">{{ money(row.original.totalMinor, row.original.currency) }}</span>
        </template>
        <template #lastOrder-cell="{ row }">
          <span class="text-sm text-gray-500">{{ formatLocalDate(row.original.lastOrderAt) }}</span>
        </template>
        <template #actions-cell="{ row }">
          <div class="flex justify-end">
            <UButton size="xs" variant="ghost" @click="filterOrdersByCustomer(row.original.email)">View orders</UButton>
          </div>
        </template>
      </UTable>
    </UCard>

    <UCard v-else>
      <div class="flex flex-wrap items-end gap-3 mb-4">
        <UFormField label="Show"><USelect v-model="filter" :items="filterItems" class="w-44" /></UFormField>
        <UFormField label="Bought"><USelect v-model="kind" :items="kindItems" class="w-40" /></UFormField>
        <form class="flex gap-2" @submit.prevent="page = 1; refresh()">
          <UInput v-model="search" placeholder="Name, email or order number" aria-label="Search orders" class="w-64" />
          <UButton type="submit" variant="outline" color="neutral">Search</UButton>
        </form>
        <UButton :href="csvUrl" external download variant="outline" color="neutral" icon="i-lucide-download" class="ml-auto">Download CSV</UButton>
      </div>

      <p v-if="data && data.orders.length === 0" class="text-sm text-gray-500 dark:text-gray-400 py-8 text-center">No orders here yet.</p>
      <UTable v-else :data="data?.orders ?? []" :columns="columns" :loading="hydrated && status === 'pending'">
        <template #number-cell="{ row }">
          <UButton variant="link" class="px-0" @click="openOrder(row.original)">#{{ row.original.number }}</UButton>
        </template>
        <template #customer-cell="{ row }">
          <span class="block max-w-40 md:max-w-none truncate" :title="row.original.name || row.original.email">{{ row.original.name || row.original.email }}</span>
          <span v-if="row.original.name" class="block max-w-40 md:max-w-none truncate text-xs text-gray-400">{{ row.original.email }}</span>
        </template>
        <template #items-cell="{ row }">
          <span class="text-sm">{{ itemsSummary(row.original) }}</span>
          <span class="block text-xs text-gray-400">{{ [...new Set(row.original.lines.map(l => KIND_LABELS[l.kind]))].join(', ') }}</span>
        </template>
        <template #total-cell="{ row }">
          <span>{{ money(row.original.totalMinor, row.original.currency) }}</span>
          <span v-if="row.original.refundedMinor > 0" class="block text-xs text-gray-400">{{ money(row.original.refundedMinor, row.original.currency) }} refunded</span>
        </template>
        <template #status-cell="{ row }">
          <UBadge :color="STATUS[row.original.status].color" variant="soft" size="sm">{{ STATUS[row.original.status].label }}</UBadge>
          <span v-if="row.original.fulfilment === 'collect' && row.original.collectAt" class="block text-xs text-gray-500">Collect {{ formatCollectAt(row.original.collectAt) }}</span>
          <span v-else-if="row.original.deliveryMethod" class="block text-xs text-gray-500">{{ row.original.deliveryMethod }}</span>
          <template v-if="hasThingsToSend(row.original, row.original.lines)">
            <span v-if="row.original.fulfilledAt" class="block text-xs text-gray-500">{{ row.original.fulfilment === 'collect' ? 'Collected' : 'Sent' }} {{ formatLocalDate(row.original.fulfilledAt) }}</span>
            <UBadge v-else color="warning" variant="outline" size="sm" class="mt-1">{{ row.original.fulfilment === 'collect' ? 'To hand over' : 'To send' }}</UBadge>
          </template>
        </template>
        <template #date-cell="{ row }">
          <span class="text-sm text-gray-500">{{ formatLocalDateTime(row.original.paidAt ?? row.original.createdAt) }}</span>
        </template>
      </UTable>

      <div v-if="data && data.total > data.perPage" class="flex justify-end mt-4">
        <UPagination v-model:page="page" :total="data.total" :items-per-page="data.perPage" />
      </div>
    </UCard>

    <USlideover v-model:open="detailOpen" :title="detail ? `Order #${detail.order.number}` : 'Order'">
      <template #body>
        <p v-if="detailLoading" class="text-sm text-gray-500">Loading…</p>
        <div v-else-if="detailError" class="space-y-3">
          <UAlert color="error" variant="soft" icon="i-lucide-circle-alert" :description="detailError" />
          <UButton v-if="openId" size="sm" variant="outline" icon="i-lucide-refresh-cw" @click="loadDetail(openId)">Try again</UButton>
        </div>
        <div v-else-if="detail" class="space-y-5">
          <div class="flex items-center justify-between gap-2">
            <UBadge :color="STATUS[detail.order.status].color" variant="soft">{{ STATUS[detail.order.status].label }}</UBadge>
            <span class="text-sm text-gray-500">{{ formatLocalDateTime(detail.order.paidAt ?? detail.order.createdAt) }}</span>
          </div>
          <!-- Near the top, so a toast (bottom right) never sits over them (QA GAP-015). -->
          <div v-if="canRefund || ((detail.order.status === 'paid' || detail.order.status === 'partially_refunded' || detail.order.status === 'refunded') && detail.order.email)" class="flex flex-wrap items-center gap-2">
            <UButton
              v-if="(detail.order.status === 'paid' || detail.order.status === 'partially_refunded' || detail.order.status === 'refunded') && detail.order.email"
              size="xs"
              variant="outline"
              color="neutral"
              icon="i-lucide-mail"
              :loading="isRunning('resend-receipt')"
              @click="resendReceipt"
            >
              Resend receipt
            </UButton>
            <UButton v-if="canRefund" size="xs" color="error" variant="outline" icon="i-lucide-undo-2" @click="startRefund">Refund</UButton>
          </div>

          <div>
            <p class="font-medium">{{ detail.order.name || 'No name given' }}</p>
            <p class="text-sm text-gray-500">{{ detail.order.email || 'No email' }}</p>
            <p v-if="detail.order.phone" class="text-sm text-gray-500">{{ detail.order.phone }}</p>
            <p v-if="detail.order.downloadConsentAt" class="text-xs text-gray-500">Agreed to get downloads straight away and lose the right to cancel, {{ formatLocalDateTime(detail.order.downloadConsentAt) }}</p>
          </div>

          <div v-if="detail.order.fulfilment === 'collect' && detail.order.collectAt" class="text-sm">
            <p class="font-medium">Collecting</p>
            <p class="text-gray-600 dark:text-gray-400">{{ formatCollectAt(detail.order.collectAt) }}</p>
          </div>

          <div v-if="detail.order.customerNote" class="text-sm">
            <p class="font-medium">Customer's note</p>
            <p class="text-gray-600 dark:text-gray-400 whitespace-pre-line">{{ detail.order.customerNote }}</p>
          </div>

          <div v-if="addressLines.length" class="text-sm">
            <p class="font-medium">Post to<template v-if="detail.order.deliveryMethod"> · {{ detail.order.deliveryMethod }}</template></p>
            <p v-for="(part, i) in addressLines" :key="i" class="text-gray-600 dark:text-gray-400">{{ part }}</p>
          </div>

          <AdminOrderSending v-if="needsSending" :order="detail.order" @changed="onSendingChanged" />

          <div class="divide-y divide-gray-100 dark:divide-gray-800 border-y border-gray-100 dark:border-gray-800">
            <div v-for="line in detail.lines" :key="line.id" class="flex justify-between gap-3 py-2">
              <div>
                <p class="text-sm font-medium">{{ line.name }}<span v-if="line.quantity > 1" class="text-gray-500"> × {{ line.quantity }}</span></p>
                <p class="text-xs text-gray-400">
                  {{ line.isDigital ? 'Download' : KIND_LABELS[line.kind] }}<template v-if="line.description"> · {{ line.description }}</template>
                  <template v-if="line.isDigital"> · downloaded {{ line.downloads === 1 ? 'once' : `${line.downloads} times` }}</template>
                </p>
                <UButton
                  v-if="line.isDigital && line.downloads > 0"
                  size="xs"
                  variant="link"
                  class="px-0 mt-0.5"
                  :loading="isRunning(`reset-dl:${line.id}`)"
                  @click="resetDownloads(line.id)"
                >
                  Reset download count
                </UButton>
              </div>
              <span class="text-sm">{{ money(line.totalMinor, detail.order.currency) }}</span>
            </div>
          </div>

          <dl class="text-sm space-y-1">
            <div v-if="detail.order.discountMinor" class="flex justify-between"><dt class="text-gray-500">Discount<template v-if="detail.order.discountCode"> ({{ detail.order.discountCode }})</template></dt><dd>−{{ money(detail.order.discountMinor, detail.order.currency) }}</dd></div>
            <div v-if="detail.order.shippingMinor" class="flex justify-between"><dt class="text-gray-500">Shipping</dt><dd>{{ money(detail.order.shippingMinor, detail.order.currency) }}</dd></div>
            <div v-if="detail.order.taxMinor" class="flex justify-between"><dt class="text-gray-500">Tax</dt><dd>{{ money(detail.order.taxMinor, detail.order.currency) }}</dd></div>
            <div class="flex justify-between font-semibold"><dt>Total</dt><dd>{{ money(detail.order.totalMinor, detail.order.currency) }}</dd></div>
            <div v-if="detail.order.refundedMinor" class="flex justify-between text-gray-500"><dt>Refunded</dt><dd>−{{ money(detail.order.refundedMinor, detail.order.currency) }}</dd></div>
          </dl>

          <div v-if="detail.refunds.length || detail.refundedElsewhereMinor" class="space-y-1">
            <p class="text-sm font-medium">Refunds</p>
            <p v-for="r in detail.refunds" :key="r.id" class="text-sm text-gray-500">
              {{ money(r.amountMinor, detail.order.currency) }} on {{ formatLocalDate(r.createdAt) }}<template v-if="r.reason"> · {{ r.reason }}</template>
            </p>
            <p v-if="detail.refundedElsewhereMinor" class="text-sm text-gray-500">{{ money(detail.refundedElsewhereMinor, detail.order.currency) }} refunded in Stripe's dashboard</p>
          </div>

          <div class="space-y-2 pt-2 border-t border-gray-100 dark:border-gray-800">
            <UFormField label="Internal notes" hint="Visible only to admins on this site.">
              <UTextarea v-model="orderNote" :rows="3" maxlength="2000" placeholder="Add a note about this order…" class="w-full" />
            </UFormField>
            <div class="flex flex-wrap items-center gap-2">
              <UButton size="xs" variant="outline" :loading="isRunning('save-note')" @click="saveNote">Save note</UButton>
            </div>
          </div>
          <p v-if="!canRefund && detail.order.status === 'pending'" class="text-sm text-gray-500">The customer hasn't finished paying. If they don't, this closes by itself.</p>
        </div>
      </template>
    </USlideover>

    <UModal v-model:open="refundOpen" title="Refund this order?" description="The money goes back to the card they paid with. Stripe's fee isn't returned to you.">
      <template #body>
        <form v-if="detail" id="refund-form" class="space-y-3" @submit.prevent="confirmRefund">
          <UFormField :label="`Amount (${detail.order.currency})`" :hint="`Up to ${money(refundLeft, detail.order.currency)}`" required>
            <UInput v-model.number="refundForm.amount" type="number" min="0.01" step="0.01" :max="fromMinorUnits(refundLeft, detail.order.currency)" required class="w-40" />
          </UFormField>
          <UFormField label="Reason" hint="Only you and your team see this"><UInput v-model="refundForm.reason" maxlength="500" class="w-full" /></UFormField>
          <UAlert v-if="refundIsFull && detail.refundNotes.length" color="warning" variant="soft" icon="i-lucide-triangle-alert" :description="detail.refundNotes.join(' ')" />
          <p v-else-if="!refundIsFull" class="text-sm text-gray-500">A part refund only gives money back. What they bought stays as it is.</p>
          <UCheckbox v-if="refundIsFull && canRestock" v-model="refundForm.restock" label="Put the items back in stock" description="Leave this off if they kept the goods, or they came back damaged." />
        </form>
      </template>
      <template #footer>
        <UButton variant="outline" color="neutral" @click="refundOpen = false">Keep</UButton>
        <UButton type="submit" form="refund-form" color="error" :loading="isRunning('refund')" :disabled="refundMinor <= 0 || refundMinor > refundLeft">Refund {{ detail ? money(Math.min(refundMinor, refundLeft), detail.order.currency) : '' }}</UButton>
      </template>
    </UModal>
  </AdminPage>
</template>

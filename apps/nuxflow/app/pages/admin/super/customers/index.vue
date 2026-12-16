<script setup lang="ts">
import { formatMoney as formatMinorMoney, toMinorUnits } from '#shared/lib/money'
import type { AdminCustomersResponse, CustomerSubscriptionRow } from '#shared/lib/super-admin-types'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Customers' })

const { data, error, refresh, status } = await useFetch<AdminCustomersResponse>('/api/v1/admin/customers', { lazy: true })
const { run, isRunning } = useAdminAction()
const { location } = useDataLocations()

const transferTarget = ref<CustomerSubscriptionRow | null>(null)
const transferEmail = ref('')
const transferRemoveOld = ref(false)

const banTarget = ref<CustomerSubscriptionRow | null>(null)
const banReason = ref('')
const banSuspendSites = ref(true)

async function resendWelcome(row: CustomerSubscriptionRow) {
  await run(
    () => $fetch<{ ok: boolean }>('/api/v1/admin/customers/resend-welcome', {
      method: 'POST',
      body: { subscriptionId: row.id },
    }),
    { key: `welcome-${row.id}`, successTitle: 'Welcome email sent', errorTitle: "Couldn't send welcome email" },
  )
}

async function migratePrice(row: CustomerSubscriptionRow) {
  const res = await run(
    () => $fetch<{ ok: boolean; effectiveAt: string }>('/api/v1/admin/customers/migrate-price', {
      method: 'POST',
      body: { subscriptionId: row.id, atPeriodEnd: true },
    }),
    { key: `migrate-${row.id}`, successTitle: 'Price migration scheduled for next renewal', errorTitle: "Couldn't schedule price migration" },
  )
  if (res) await refresh()
}

async function confirmTransfer() {
  if (!transferTarget.value?.site || !transferEmail.value.trim()) return
  const res = await run(
    () => $fetch<{ ok: boolean }>(`/api/v1/admin/sites/${transferTarget.value!.site!.id}/transfer`, {
      method: 'POST',
      body: { newOwnerEmail: transferEmail.value.trim(), removePreviousOwner: transferRemoveOld.value },
    }),
    { key: `transfer-${transferTarget.value.id}`, successTitle: 'Ownership transferred', errorTitle: "Couldn't transfer ownership" },
  )
  if (res) {
    transferTarget.value = null
    await refresh()
  }
}

async function confirmBan(banned: boolean) {
  if (!banTarget.value?.owner) return
  const res = await run(
    () => $fetch<{ ok: boolean }>(`/api/v1/admin/customers/${banTarget.value!.owner!.id}/ban`, {
      method: 'POST',
      body: { banned, reason: banReason.value.trim() || undefined, suspendSites: banSuspendSites.value },
    }),
    { key: `ban-${banTarget.value.id}`, successTitle: banned ? 'Customer account suspended' : 'Customer account unsuspended', errorTitle: "Couldn't update customer status" },
  )
  if (res) {
    banTarget.value = null
    await refresh()
  }
}

const search = ref('')
const filter = ref<'all' | 'active' | 'trialing' | 'past_due' | 'paused_ended' | 'abandoned'>('all')

const filterOptions = computed(() => {
  const s = data.value?.summary
  return [
    { label: `All (${data.value?.subscriptions.length ?? 0})`, value: 'all' },
    { label: `Active (${s?.activeCount ?? 0})`, value: 'active' },
    { label: `Trials (${s?.trialingCount ?? 0})`, value: 'trialing' },
    { label: `Past due (${s?.pastDueCount ?? 0})`, value: 'past_due' },
    { label: `Paused & ended (${s?.pausedOrEndedCount ?? 0})`, value: 'paused_ended' },
    { label: `Abandoned checkouts (${s?.abandonedCheckoutCount ?? 0})`, value: 'abandoned' },
  ]
})

const ENDED_STATUSES = new Set(['paused', 'unpaid', 'canceled', 'incomplete_expired'])

const filtered = computed<CustomerSubscriptionRow[]>(() => {
  const q = search.value.trim().toLowerCase()
  return (data.value?.subscriptions ?? []).filter((row) => {
    if (filter.value === 'active' && row.status !== 'active') return false
    if (filter.value === 'trialing' && row.status !== 'trialing') return false
    if (filter.value === 'past_due' && row.status !== 'past_due') return false
    if (filter.value === 'paused_ended' && !(ENDED_STATUSES.has(row.status) || row.pausedForNonPayment || row.abandonedCheckout === false && row.status === 'canceled')) return false
    if (filter.value === 'paused_ended' && row.abandonedCheckout) return false
    if (filter.value === 'abandoned' && !row.abandonedCheckout) return false

    if (!q) return true
    return (row.owner?.name.toLowerCase().includes(q) ?? false)
      || (row.owner?.email.toLowerCase().includes(q) ?? false)
      || (row.site?.name.toLowerCase().includes(q) ?? false)
      || (row.site?.domain.toLowerCase().includes(q) ?? false)
      || row.requestedSiteName.toLowerCase().includes(q)
      || row.requestedSubdomain.toLowerCase().includes(q)
      || (row.plan?.name.toLowerCase().includes(q) ?? false)
  })
})

type Color = 'success' | 'warning' | 'error' | 'primary' | 'neutral'
/** A cancelled subscription never renews; Stripe keeps the last period's end on it. */
function periodEndLabel(row: { status: string; cancelAtPeriodEnd: boolean; currentPeriodEnd: string | null }): string {
  if (row.status === 'canceled' || row.status === 'incomplete_expired') {
    return row.currentPeriodEnd && new Date(row.currentPeriodEnd).getTime() > Date.now() ? 'Access until' : 'Ended'
  }
  return row.cancelAtPeriodEnd ? 'Ends' : 'Renews'
}

const statusColor: Record<string, Color> = {
  active: 'success',
  trialing: 'primary',
  past_due: 'warning',
  paused: 'warning',
  unpaid: 'error',
  canceled: 'neutral',
  incomplete: 'neutral',
  incomplete_expired: 'neutral',
  checkout: 'neutral',
}
const statusLabel: Record<string, string> = {
  active: 'Active',
  trialing: 'Trial',
  past_due: 'Past due',
  paused: 'Paused',
  unpaid: 'Unpaid',
  canceled: 'Canceled',
  incomplete: 'Incomplete',
  incomplete_expired: 'Expired',
  checkout: 'Abandoned checkout',
}

function formatMoney(amount: number, currency: string): string {
  return formatMinorMoney(toMinorUnits(amount, currency), currency)
}

const formattedMrr = computed(() => {
  const entries = Object.entries(data.value?.summary.mrrByCurrency ?? {})
  if (!entries.length) return '—'
  return entries.map(([currency, amount]) => formatMoney(amount, currency)).join(' + ')
})

function stripeDashboardLink(row: CustomerSubscriptionRow): { url: string; label: string } | null {
  if (row.stripeSubscriptionId) {
    return { url: `https://dashboard.stripe.com/subscriptions/${row.stripeSubscriptionId}`, label: 'Open subscription in Stripe' }
  }
  if (row.stripeCustomerId) {
    return { url: `https://dashboard.stripe.com/customers/${row.stripeCustomerId}`, label: 'Open customer in Stripe' }
  }
  return null
}

const columns = [
  { accessorKey: 'owner', header: 'Customer' },
  { accessorKey: 'site', header: 'Site' },
  { accessorKey: 'plan', header: 'Plan & MRR' },
  { accessorKey: 'status', header: 'Stripe status' },
  { accessorKey: 'currentPeriodEnd', header: 'Period / Created' },
  { id: 'actions', header: actionsHeader },
]
</script>

<template>
  <AdminPage
    title="Customers"
    description="Hosting sign-ups, Stripe subscriptions, monthly revenue and abandoned checkouts."
    width="wide"
  >
    <template #actions>
      <UButton variant="soft" size="sm" icon="i-lucide-refresh-cw" :loading="status === 'pending'" @click="refresh()">
        Refresh
      </UButton>
    </template>

    <UAlert
      v-if="error"
      color="error"
      variant="soft"
      icon="i-lucide-circle-alert"
      :description="getErrorMessage(error, 'Could not load customers')"
    />

    <template v-else-if="data">
      <UAlert
        v-if="data.unreachablePools.length"
        color="warning"
        variant="soft"
        icon="i-lucide-triangle-alert"
        :description="`Couldn't reach ${data.unreachablePools.join(', ')}, so sites in those pools show as not loaded.`"
      />

      <!-- Summary KPI cards -->
      <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <UCard>
          <p class="text-xs text-gray-500">Monthly revenue (MRR)</p>
          <p class="mt-1 text-2xl font-bold text-gray-900 dark:text-white">{{ formattedMrr }}</p>
          <p class="mt-0.5 text-xs text-gray-400">{{ data.summary.totalCustomers }} {{ data.summary.totalCustomers === 1 ? 'customer' : 'customers' }}</p>
        </UCard>

        <UCard class="cursor-pointer" @click="filter = 'active'">
          <p class="text-xs text-gray-500">Active</p>
          <p class="mt-1 text-2xl font-bold text-green-600 dark:text-green-400">{{ data.summary.activeCount }}</p>
          <p class="mt-0.5 text-xs text-gray-400">Paying subscriptions</p>
        </UCard>

        <UCard class="cursor-pointer" @click="filter = 'trialing'">
          <p class="text-xs text-gray-500">Trials</p>
          <p class="mt-1 text-2xl font-bold text-primary-600 dark:text-primary-400">{{ data.summary.trialingCount }}</p>
          <p class="mt-0.5 text-xs text-gray-400">In free trial</p>
        </UCard>

        <UCard class="cursor-pointer" @click="filter = data.summary.pastDueCount > 0 ? 'past_due' : 'paused_ended'">
          <p class="text-xs text-gray-500">Past due / Paused</p>
          <p class="mt-1 text-2xl font-bold" :class="data.summary.pastDueCount + data.summary.pausedOrEndedCount > 0 ? 'text-amber-600 dark:text-amber-400' : 'text-gray-900 dark:text-white'">
            {{ data.summary.pastDueCount }} / {{ data.summary.pausedOrEndedCount }}
          </p>
          <p class="mt-0.5 text-xs text-gray-400">Retrying / paused or ended</p>
        </UCard>

        <UCard class="cursor-pointer" @click="filter = 'abandoned'">
          <p class="text-xs text-gray-500">Abandoned checkouts</p>
          <p class="mt-1 text-2xl font-bold text-gray-900 dark:text-white">{{ data.summary.abandonedCheckoutCount }}</p>
          <p class="mt-0.5 text-xs text-gray-400">Started, never paid</p>
        </UCard>
      </div>

      <UAlert
        v-if="data.endedSiteRetentionDays"
        color="info"
        variant="soft"
        icon="i-lucide-clock"
        :description="`Ended-site retention is set to ${data.endedSiteRetentionDays} days. Paused, unpaid or canceled sites are automatically deleted after ${data.endedSiteRetentionDays} days (configure in Super Admin → Platform).`"
      />

      <div class="flex flex-wrap items-center gap-2">
        <UInput v-model="search" icon="i-lucide-search" placeholder="Find by customer, site, subdomain or plan…" size="sm" class="w-72" aria-label="Find customers" />
        <USelect v-model="filter" :items="filterOptions" size="sm" class="w-56" aria-label="Subscription filter" />
        <span class="text-xs text-gray-500 ml-auto">{{ filtered.length }} of {{ data.subscriptions.length }} records</span>
      </div>

      <UCard>
        <UTable :data="filtered" :columns="columns">
          <template #owner-cell="{ row }">
            <div v-if="row.original.owner" class="text-sm leading-tight">
              <div class="font-medium text-gray-900 dark:text-white">{{ row.original.owner.name }}</div>
              <div class="text-xs text-gray-500">{{ row.original.owner.email }}</div>
            </div>
            <span v-else class="text-sm text-gray-400">Deleted account</span>
          </template>

          <template #site-cell="{ row }">
            <div v-if="row.original.site" class="text-sm leading-tight">
              <div class="flex items-center gap-1.5">
                <a :href="`https://${row.original.site.domain}`" target="_blank" class="font-medium text-primary-500 hover:underline">
                  {{ row.original.site.name }}
                </a>
                <UBadge
                  v-if="row.original.site.status !== 'active'"
                  :color="row.original.site.status === 'maintenance' ? 'warning' : 'error'"
                  variant="soft"
                  size="xs"
                  class="capitalize"
                >
                  {{ row.original.site.status }}
                </UBadge>
              </div>
              <div class="text-xs text-gray-500">
                {{ row.original.site.domain }}
                <span v-if="row.original.site.poolId" class="text-gray-400"> · {{ row.original.site.poolId }}</span>
                <AdminEuBadge :location="location(row.original.site.poolId)" class="ml-1" />
              </div>
            </div>
            <div v-else class="text-sm leading-tight text-gray-500">
              <div>{{ row.original.requestedSiteName }}</div>
              <div class="text-xs text-gray-400">{{ row.original.requestedSubdomain }} · {{ row.original.abandonedCheckout ? 'Not provisioned' : 'Site deleted' }}</div>
            </div>
          </template>

          <template #plan-cell="{ row }">
            <div v-if="row.original.plan" class="text-sm leading-tight space-y-1">
              <div class="flex flex-wrap items-center gap-1">
                <span class="font-medium text-gray-900 dark:text-white">{{ row.original.plan.name }}</span>
                <UBadge v-if="row.original.isLegacyPrice" color="warning" variant="subtle" size="xs">Legacy price</UBadge>
                <UBadge v-if="row.original.discountCode || row.original.discountPercent || row.original.discountAmountMinor" color="success" variant="subtle" size="xs">
                  {{ row.original.discountCode || 'Discount' }}<template v-if="row.original.discountPercent"> ({{ row.original.discountPercent }}% off)</template>
                </UBadge>
              </div>
              <div class="text-xs text-gray-500">
                <template v-if="row.original.monthlyRevenue > 0">
                  {{ formatMoney(row.original.monthlyRevenue, row.original.plan.currency) }}/mo
                </template>
                <template v-else>—</template>
                <span class="text-gray-400"> · {{ row.original.interval === 'year' ? 'yearly' : 'monthly' }}</span>
              </div>
            </div>
            <span v-else class="text-sm text-gray-400">—</span>
          </template>

          <template #status-cell="{ row }">
            <div class="space-y-1">
              <div class="flex flex-wrap items-center gap-1">
                <UBadge :color="statusColor[row.original.status] ?? 'neutral'" variant="soft" size="xs">
                  {{ statusLabel[row.original.status] ?? row.original.status }}
                </UBadge>
                <UBadge v-if="row.original.pausedForNonPayment" color="warning" variant="outline" size="xs">
                  Paused
                </UBadge>
                <UBadge v-if="row.original.cancelAtPeriodEnd" color="warning" variant="outline" size="xs">
                  Cancels at period end
                </UBadge>
              </div>
              <p v-if="row.original.pastDueSince" class="text-xs text-amber-600 dark:text-amber-400">
                Past due since {{ formatLocalDate(row.original.pastDueSince) }}
              </p>
              <p v-if="row.original.scheduledDeletionAt" class="text-xs text-red-600 dark:text-red-400">
                Auto-deletes {{ formatLocalDate(row.original.scheduledDeletionAt) }}
              </p>
            </div>
          </template>

          <template #currentPeriodEnd-cell="{ row }">
            <div class="text-xs text-gray-500 leading-tight">
              <div v-if="row.original.currentPeriodEnd">
                {{ periodEndLabel(row.original) }} {{ formatLocalDate(row.original.currentPeriodEnd) }}
              </div>
              <div class="text-gray-400">Started {{ formatLocalDate(row.original.createdAt) }}</div>
            </div>
          </template>

          <template #actions-cell="{ row }">
            <div class="flex items-center justify-end gap-1">
              <UButton
                v-if="row.original.site && row.original.owner"
                variant="ghost"
                size="xs"
                icon="i-lucide-mail"
                :loading="isRunning(`welcome-${row.original.id}`)"
                title="Resend welcome email"
                aria-label="Resend welcome email"
                @click="resendWelcome(row.original)"
              />
              <UButton
                v-if="row.original.isLegacyPrice && row.original.stripeSubscriptionId"
                variant="ghost"
                size="xs"
                color="warning"
                icon="i-lucide-arrow-up-circle"
                :loading="isRunning(`migrate-${row.original.id}`)"
                title="Migrate to current plan price at renewal"
                aria-label="Migrate to current plan price"
                @click="migratePrice(row.original)"
              />
              <UButton
                v-if="row.original.site"
                variant="ghost"
                size="xs"
                icon="i-lucide-user-round-cog"
                title="Transfer ownership"
                aria-label="Transfer ownership"
                @click="transferTarget = row.original; transferEmail = ''; transferRemoveOld = false"
              />
              <UButton
                v-if="row.original.owner"
                variant="ghost"
                size="xs"
                color="error"
                icon="i-lucide-ban"
                title="Ban / suspend customer"
                aria-label="Ban customer"
                @click="banTarget = row.original; banReason = ''; banSuspendSites = true"
              />
              <UButton
                v-if="stripeDashboardLink(row.original)"
                :to="stripeDashboardLink(row.original)!.url"
                target="_blank"
                variant="ghost"
                size="xs"
                icon="i-lucide-external-link"
                :title="stripeDashboardLink(row.original)!.label"
                :aria-label="stripeDashboardLink(row.original)!.label"
              />
            </div>
          </template>
        </UTable>

        <div v-if="!filtered.length" class="py-8 text-center text-sm text-gray-500">
          No customer subscriptions match the current filter.
        </div>
      </UCard>

      <UModal :open="!!transferTarget" title="Transfer site ownership" @update:open="(v: boolean) => { if (!v) transferTarget = null }">
        <template #body>
          <div class="space-y-3 text-sm">
            <p class="text-gray-600 dark:text-gray-300">
              Transfer <strong>{{ transferTarget?.site?.name }}</strong> ({{ transferTarget?.site?.domain }}) to another existing user account. The account needs a confirmed email address (or a team role on some site).
            </p>
            <UFormField label="New owner email">
              <UInput v-model="transferEmail" type="email" placeholder="user@example.com" class="w-full" />
            </UFormField>
            <UCheckbox v-model="transferRemoveOld" label="Remove previous owner's admin role on this site" />
          </div>
        </template>
        <template #footer>
          <UButton variant="ghost" @click="transferTarget = null">Cancel</UButton>
          <UButton color="primary" :loading="!!transferTarget && isRunning(`transfer-${transferTarget.id}`)" :disabled="!transferEmail.trim()" @click="confirmTransfer">Transfer</UButton>
        </template>
      </UModal>

      <UModal :open="!!banTarget" title="Customer account access" @update:open="(v: boolean) => { if (!v) banTarget = null }">
        <template #body>
          <div class="space-y-3 text-sm">
            <p class="text-gray-600 dark:text-gray-300">
              Manage account access for <strong>{{ banTarget?.owner?.email }}</strong>.
            </p>
            <UFormField label="Reason (optional)">
              <UInput v-model="banReason" placeholder="e.g. Abuse / chargeback" class="w-full" />
            </UFormField>
            <UCheckbox v-model="banSuspendSites" label="Also suspend all hosted sites owned by this account" />
          </div>
        </template>
        <template #footer>
          <UButton variant="ghost" @click="banTarget = null">Cancel</UButton>
          <UButton variant="outline" :loading="!!banTarget && isRunning(`ban-${banTarget.id}`)" @click="confirmBan(false)">Unban</UButton>
          <UButton color="error" :loading="!!banTarget && isRunning(`ban-${banTarget.id}`)" @click="confirmBan(true)">Ban account</UButton>
        </template>
      </UModal>
    </template>

    <AdminLoading v-else />
  </AdminPage>
</template>

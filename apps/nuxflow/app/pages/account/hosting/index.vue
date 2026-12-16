<script setup lang="ts">
import type { CustomerHostedSite, CustomerHostingResponse, HostingSignupInfo } from '#shared/lib/hosting-types'
import { formatMoney as formatMinorMoney } from '#shared/lib/money'
// "My hosting", on the accounts origin of a hosting platform: the customer's sites, their
// plan and billing state, and the way into Stripe's Customer Portal for card, invoices,
// plan changes and cancelling. Arriving from Stripe Checkout (?welcome=<id>) shows the
// site being set up until the webhook has created it.
definePageMeta({ layout: false, middleware: ['auth'], authWide: true })
useHead({ title: 'My hosting' })


const { isAccountsHost, accountsLink } = useAccounts()
if (!isAccountsHost) await navigateTo(accountsLink('/account/hosting'), { external: true })

const route = useRoute()
const { run } = useAdminAction()
const headers = useRequestHeaders(['cookie'])
const { data, refresh } = await useFetch<CustomerHostingResponse>('/api/accounts/hosting/subscriptions', {
  headers,
  default: () => ({ subscriptions: [] }),
})
const { data: signupInfo } = await useFetch<HostingSignupInfo>('/api/accounts/hosting', {
  default: () => ({ enabled: false, signupsOpen: false, sitesDomain: null, plans: [], termsUrl: null }),
})

const welcomeId = computed(() => typeof route.query.welcome === 'string' ? route.query.welcome : null)
const welcoming = computed(() => {
  if (!welcomeId.value) return null
  return data.value.subscriptions.find(s => s.id === welcomeId.value) ?? null
})
// Stripe redirects back before (or just after) its webhook arrives — keep checking for a
// minute or so until the site exists.
const settingUp = computed(() => !!welcomeId.value && !welcoming.value?.site)
let polls = 0
let timer: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  if (!settingUp.value) return
  timer = setInterval(async () => {
    polls++
    await refresh()
    if (!settingUp.value || polls > 30) clearInterval(timer)
  }, 3000)
})
onBeforeUnmount(() => clearInterval(timer))

type BadgeColor = 'success' | 'warning' | 'error' | 'neutral' | 'info'
function statusOf(s: CustomerHostedSite): { label: string; color: BadgeColor; note: string } {
  // Paused for an unpaid bill (billing set it). Maintenance the customer or operator chose
  // isn't a payment problem and doesn't get the "pay the invoice" note.
  if (s.paused) {
    return { label: 'Paused', color: 'error', note: s.status === 'canceled'
      ? 'Your plan has ended, so visitors see a "back soon" page. Nothing has been deleted — restart your plan anytime to bring your site back online.'
      : 'Visitors see a "back soon" page. Pay the outstanding invoice under Billing and it reopens by itself. Nothing has been deleted.' }
  }
  if (s.site?.status === 'suspended') return { label: 'Suspended', color: 'error', note: 'Please contact us about this site.' }
  if (s.site?.status === 'maintenance') return { label: 'Maintenance', color: 'warning', note: 'Visitors see a "back soon" page while the site is in maintenance mode.' }
  if (s.status === 'past_due') return { label: 'Payment failing', color: 'warning', note: 'Your last payment didn\'t go through. Please check your card under Billing.' }
  if (s.status === 'trialing') return { label: 'Free trial', color: 'info', note: s.currentPeriodEnd ? `First payment on ${formatDate(s.currentPeriodEnd)}.` : '' }
  if (s.status === 'canceled' || s.status === 'unpaid') return { label: 'Ended', color: 'neutral', note: '' }
  if (s.cancelAtPeriodEnd) return { label: 'Cancelling', color: 'warning', note: `Ends on ${formatDate(s.currentPeriodEnd)}. You can undo this under Billing.` }
  if (!s.site) return { label: 'Setting up', color: 'info', note: 'Your site is being created.' }
  return { label: 'Active', color: 'success', note: s.currentPeriodEnd ? `Renews on ${formatDate(s.currentPeriodEnd)}.` : '' }
}

function adminLink(domain: string): string {
  return `https://${domain}/_nuxflow/auth/start?${new URLSearchParams({ return_to: '/admin' })}`
}

// Not isRunning(): stays set on success, because the browser is about to leave for Stripe.
const opening = ref<string | null>(null)
const restarting = ref<string | null>(null)
const restartedId = computed(() => typeof route.query.restarted === 'string' ? route.query.restarted : null)

function canRestart(s: CustomerHostedSite): boolean {
  return Boolean(s.site) && s.site?.status !== 'suspended' && (s.status === 'canceled' || s.status === 'unpaid')
}

function billedPriceLabel(s: CustomerHostedSite): string | null {
  if (s.billedAmountMinor == null || !s.billedCurrency) return null
  const formatted = formatMinorMoney(s.billedAmountMinor, s.billedCurrency)
  return `${formatted}/${s.interval === 'year' ? 'yr' : 'mo'}`
}

async function openBilling(id: string) {
  opening.value = id
  const res = await run(() => $fetch<{ url: string }>('/api/accounts/hosting/billing-portal', { method: 'POST', body: { id } }), { errorTitle: "Couldn't open billing" })
  if (res) window.location.href = res.url
  else opening.value = null
}

// ── EU storage ────────────────────────────────────────────────────────────────
const { run: runEu, isRunning: isRunningEu } = useAdminAction()
const euTarget = ref<CustomerHostedSite | null>(null)

/** Offered when the plan includes it and the site is known to be somewhere else. */
function canRequestEu(s: CustomerHostedSite): boolean {
  return !!s.site && s.euAllowed && !s.euRequested && s.storedIn === null && !s.paused
}

async function requestEu() {
  if (!euTarget.value) return
  const id = euTarget.value.id
  const res = await runEu(() => $fetch<{ requested: boolean }>('/api/accounts/hosting/eu-storage', { method: 'POST', body: { id } }), {
    successTitle: 'EU storage requested',
    errorTitle: "Couldn't request EU storage",
    key: 'eu',
  })
  if (!res) return
  euTarget.value = null
  await refresh()
}

// ── Restart modal ─────────────────────────────────────────────────────────────
const restartTarget = ref<CustomerHostedSite | null>(null)
const restartPlanId = ref('')
const restartInterval = ref<'month' | 'year'>('month')
const restartPromo = ref('')

function openRestartModal(s: CustomerHostedSite) {
  restartTarget.value = s
  restartPlanId.value = s.plan?.id ?? signupInfo.value.plans[0]?.id ?? ''
  restartInterval.value = s.interval
  restartPromo.value = ''
}

async function confirmRestart() {
  if (!restartTarget.value) return
  restarting.value = restartTarget.value.id
  const res = await run(() => $fetch<{ url: string }>('/api/accounts/hosting/restart', {
    method: 'POST',
    body: {
      id: restartTarget.value!.id,
      ...(restartPlanId.value ? { planId: restartPlanId.value } : {}),
      interval: restartInterval.value,
      ...(restartPromo.value.trim() ? { promoCode: restartPromo.value.trim() } : {}),
    },
  }), { errorTitle: "Couldn't restart plan" })
  if (res) window.location.href = res.url
  else restarting.value = null
}

// ── Transfer ownership modal ──────────────────────────────────────────────────
const transferTarget = ref<CustomerHostedSite | null>(null)
const transferEmail = ref('')
const transferRemoveSelf = ref(false)
const transferring = ref(false)
const transferError = ref('')

function openTransferModal(s: CustomerHostedSite) {
  transferTarget.value = s
  transferEmail.value = ''
  transferRemoveSelf.value = false
  transferError.value = ''
}

async function confirmTransfer() {
  const email = transferEmail.value.trim()
  if (!transferTarget.value?.site || !email) return
  if (!/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(email)) {
    transferError.value = 'Enter a valid email address.'
    return
  }
  transferError.value = ''
  transferring.value = true
  try {
    const res = await run(
      async () => {
        try {
          return await $fetch<{ ok: boolean }>(`/api/accounts/hosting/sites/${transferTarget.value!.site!.id}/transfer`, {
            method: 'POST',
            body: { newOwnerEmail: email, removePreviousOwner: transferRemoveSelf.value },
          })
        } catch (e: unknown) {
          transferError.value = getErrorMessage(e, "Couldn't transfer ownership")
          throw e
        }
      },
      { successTitle: 'Ownership transferred', errorTitle: "Couldn't transfer ownership" },
    )
    if (res) {
      transferTarget.value = null
      await refresh()
    }
  } finally {
    transferring.value = false
  }
}

// ── Delete site modal ─────────────────────────────────────────────────────────
const deleteTarget = ref<CustomerHostedSite | null>(null)
const deleteConfirmDomain = ref('')
const deleting = ref(false)
const deleteError = ref('')

function openDeleteModal(s: CustomerHostedSite) {
  deleteTarget.value = s
  deleteConfirmDomain.value = ''
  deleteError.value = ''
}

async function confirmDeleteSite() {
  if (!deleteTarget.value?.site) return
  deleteError.value = ''
  deleting.value = true
  const url = `/api/accounts/hosting/sites/${deleteTarget.value.id}`
  try {
    const ok = await run(async () => {
      try {
        await $fetch<unknown>(url, {
          method: 'DELETE',
          query: { confirmDomain: deleteConfirmDomain.value.trim() },
        })
        return true
      } catch (e: unknown) {
        deleteError.value = getErrorMessage(e, "Couldn't delete site")
        throw e
      }
    }, { successTitle: 'Site deleted', errorTitle: "Couldn't delete site" })
    if (ok) {
      deleteTarget.value = null
      await refresh()
    }
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <NuxtLayout name="auth">
    <div class="space-y-6">
      <div class="flex flex-wrap items-end justify-between gap-3">
        <div>
          <NuxtLink to="/account" class="text-sm text-gray-500 hover:text-gray-700 dark:hover:text-gray-300">← Your account</NuxtLink>
          <h1 class="text-2xl font-bold text-gray-900 dark:text-white mt-1">My hosting</h1>
          <p class="text-sm text-gray-500">Your sites, plans and billing.</p>
        </div>
        <UButton to="/account/hosting/new" icon="i-lucide-plus">Start a new site</UButton>
      </div>

      <UCard v-if="settingUp">
        <div class="flex items-center gap-4 py-2">
          <UIcon name="i-lucide-loader-circle" class="size-8 animate-spin text-primary-500 shrink-0" />
          <div>
            <p class="font-semibold text-gray-900 dark:text-white">Thank you! Setting up your site…</p>
            <p class="text-sm text-gray-500">This usually takes a few seconds. We'll also email you when it's ready.</p>
          </div>
        </div>
      </UCard>
      <UAlert
        v-else-if="welcoming?.site"
        color="success"
        variant="soft"
        icon="i-lucide-party-popper"
        :title="`${welcoming.site.name} is ready`"
        description="Open the admin to choose a design and add your pages."
      />

      <UCard v-if="!data.subscriptions.length && !settingUp">
        <div class="text-center py-6 space-y-3">
          <p class="font-medium text-gray-900 dark:text-white">No sites yet</p>
          <p class="text-sm text-gray-500">Pick a plan and choose your address. Your site is ready a few seconds after you pay.</p>
          <UButton to="/account/hosting/new">See plans</UButton>
        </div>
      </UCard>

      <UAlert
        v-if="restartedId"
        color="success"
        variant="soft"
        icon="i-lucide-check-circle"
        title="Welcome back!"
        description="Your subscription is restarting — your site will reopen within a few seconds."
      />

      <UCard v-for="s in data.subscriptions" :key="s.id">
        <div class="flex flex-wrap items-start justify-between gap-4">
          <div class="min-w-0 space-y-1">
            <div class="flex items-center gap-2">
              <p class="font-semibold text-gray-900 dark:text-white truncate">{{ s.site?.name ?? s.requestedSiteName }}</p>
              <UBadge :color="statusOf(s).color" variant="subtle" size="sm">{{ statusOf(s).label }}</UBadge>
            </div>
            <a v-if="s.site" :href="`https://${s.site.domain}`" target="_blank" class="text-sm text-primary-500 hover:underline">{{ s.site.domain }}</a>
            <p class="text-sm text-gray-500">
              {{ s.plan?.name ?? 'Plan' }}
              <template v-if="billedPriceLabel(s)"> · {{ billedPriceLabel(s) }}</template>
              <template v-else> · billed {{ s.interval === 'year' ? 'yearly' : 'monthly' }}</template>
              <UBadge v-if="s.discountCode" size="xs" variant="subtle" color="success" class="ml-1.5">
                {{ s.discountCode }}<template v-if="s.discountPercent"> ({{ s.discountPercent }}% off)</template>
              </UBadge>
            </p>
            <p v-if="statusOf(s).note" class="text-xs text-gray-500">{{ statusOf(s).note }}</p>
            <p v-if="s.site && s.storedIn === 'eu'" class="text-xs text-gray-500 flex items-center gap-1">
              <UIcon name="i-lucide-map-pin" class="size-3.5 shrink-0" /> Database and files stored in the EU
            </p>
            <p v-else-if="s.site && s.euRequested" class="text-xs text-gray-500">EU data storage requested. We'll agree a time with you before we move your site.</p>
            <UButton v-else-if="canRequestEu(s)" variant="link" size="xs" icon="i-lucide-map-pin" class="px-0" @click="euTarget = s">Request EU data storage</UButton>
            <p v-if="s.scheduledDeletionAt" class="text-xs text-red-600 dark:text-red-400">
              Scheduled for automatic deletion on {{ formatDate(s.scheduledDeletionAt) }}. Download a backup or restart your plan before then.
            </p>
          </div>
          <div class="flex flex-wrap gap-2">
            <UButton v-if="canRestart(s)" color="primary" icon="i-lucide-rotate-ccw" :loading="restarting === s.id" @click="openRestartModal(s)">Restart plan</UButton>
            <UButton v-if="s.site && s.site.status !== 'suspended'" :to="adminLink(s.site.domain)" external variant="soft" trailing-icon="i-lucide-arrow-up-right">Open admin</UButton>
            <UButton variant="outline" color="neutral" icon="i-lucide-credit-card" :loading="opening === s.id" @click="openBilling(s.id)">Billing</UButton>
            <UButton v-if="s.site && s.site.status !== 'suspended' && !s.paused" variant="ghost" color="neutral" icon="i-lucide-user-round-cog" aria-label="Transfer ownership" @click="openTransferModal(s)" />
            <UButton v-if="s.site" variant="ghost" color="error" icon="i-lucide-trash-2" aria-label="Delete site" @click="openDeleteModal(s)" />
          </div>
        </div>
        <div v-if="s.site && !s.paused" class="mt-4 pt-4 border-t border-gray-100 dark:border-gray-800">
          <AccountsHostingDomains :subscription-id="s.id" />
        </div>
      </UCard>

      <p class="text-xs text-gray-500 text-center">
        Billing opens Stripe, where you can update your card, download invoices, change plan or cancel.
        You can always take your site with you: Admin → Administration → Import & backup.
      </p>

      <UModal :open="!!euTarget" title="Store this site in the EU" @update:open="(v: boolean) => { if (!v) euTarget = null }">
        <template #body>
          <div class="space-y-3 text-sm text-gray-600 dark:text-gray-300">
            <p>We'll move <strong>{{ euTarget?.site?.name }}</strong> so its database and files are stored in the EU. Your plan includes this, so it costs nothing extra.</p>
            <p>The move usually takes a few minutes. Visitors see a "back soon" page during it, so we'll agree a time with you first.</p>
            <p>Your account and billing details, and anything you send to AI tools or by email, aren't covered.</p>
          </div>
        </template>
        <template #footer>
          <UButton variant="ghost" @click="euTarget = null">Cancel</UButton>
          <UButton :loading="isRunningEu('eu')" @click="requestEu">Request it</UButton>
        </template>
      </UModal>

      <UModal :open="!!restartTarget" title="Restart hosting plan" @update:open="(v: boolean) => { if (!v) restartTarget = null }">
        <template #body>
          <div class="space-y-4 text-sm">
            <p class="text-gray-500">
              Restart <strong>{{ restartTarget?.site?.name ?? restartTarget?.requestedSiteName }}</strong>. All your existing content and settings are intact.
            </p>
            <UFormField v-if="signupInfo.plans.length" label="Plan">
              <USelect
                v-model="restartPlanId"
                :items="signupInfo.plans.map(p => ({ label: p.name, value: p.id }))"
                class="w-full"
              />
            </UFormField>
            <UFormField label="Billing interval">
              <USelect
                v-model="restartInterval"
                :items="[{ label: 'Monthly', value: 'month' }, { label: 'Yearly', value: 'year' }]"
                class="w-full"
              />
            </UFormField>
            <UFormField label="Promotion code (optional)">
              <UInput v-model="restartPromo" placeholder="e.g. WELCOME20" class="w-full" autocomplete="off" />
            </UFormField>
          </div>
        </template>
        <template #footer>
          <UButton variant="ghost" @click="restartTarget = null">Cancel</UButton>
          <UButton color="primary" :loading="!!restarting" @click="confirmRestart">Continue to payment</UButton>
        </template>
      </UModal>

      <UModal :open="!!transferTarget" title="Transfer site ownership" @update:open="(v: boolean) => { if (!v) transferTarget = null }">
        <template #body>
          <div class="space-y-3 text-sm">
            <p class="text-gray-600 dark:text-gray-300">
              Transfer <strong>{{ transferTarget?.site?.name }}</strong> ({{ transferTarget?.site?.domain }}) and its billing ownership to another existing account. Their account needs a confirmed email address.
            </p>
            <UFormField label="New owner email">
              <UInput v-model="transferEmail" type="email" placeholder="colleague@example.com" class="w-full" />
            </UFormField>
            <UCheckbox v-model="transferRemoveSelf" label="Remove my admin access from this site after transfer" />
            <UAlert v-if="transferError" color="error" variant="soft" icon="i-lucide-circle-alert" :description="transferError" />
          </div>
        </template>
        <template #footer>
          <UButton variant="ghost" @click="transferTarget = null">Cancel</UButton>
          <UButton color="primary" :loading="transferring" :disabled="!transferEmail.trim()" @click="confirmTransfer">Transfer ownership</UButton>
        </template>
      </UModal>

      <UModal :open="!!deleteTarget" title="Delete site permanently?" @update:open="(v: boolean) => { if (!v) deleteTarget = null }">
        <template #body>
          <div class="space-y-3 text-sm">
            <p class="text-gray-600 dark:text-gray-300">
              This cancels any active subscription and permanently deletes <strong>{{ deleteTarget?.site?.domain }}</strong> and all of its pages, media, and settings. This cannot be undone.
            </p>
            <UFormField :label="`Type ${deleteTarget?.site?.domain} to confirm`">
              <UInput v-model="deleteConfirmDomain" :placeholder="deleteTarget?.site?.domain" class="w-full" autocomplete="off" />
            </UFormField>
            <UAlert v-if="deleteError" color="error" variant="soft" icon="i-lucide-circle-alert" :description="deleteError" />
          </div>
        </template>
        <template #footer>
          <UButton variant="ghost" @click="deleteTarget = null">Cancel</UButton>
          <UButton
            color="error"
            :loading="deleting"
            :disabled="deleteConfirmDomain.trim().toLowerCase() !== deleteTarget?.site?.domain?.toLowerCase()"
            @click="confirmDeleteSite"
          >
            Delete site permanently
          </UButton>
        </template>
      </UModal>
    </div>
  </NuxtLayout>
</template>

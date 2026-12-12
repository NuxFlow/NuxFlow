<script setup lang="ts">
import { tierIntervalLabel, type AccountMembership, type TierSummary } from '#shared/lib/membership-types'
// This site's side of "My account": membership, notifications and post-by-email for the
// site you're on. The account's own sign-in settings are at the bottom — on a site's
// own domain under central sign-in, only a link to the accounts origin (see useAccounts).
const { isSupported, isSubscribed, isLoading, error: pushError, subscribe, unsubscribe, refreshStatus } = usePushNotifications()
const vapidConfigured = ref(false)

onMounted(async () => {
  try {
    const { publicKey } = await $fetch<{ publicKey: string | null }>('/api/v1/push/vapid-public-key')
    vapidConfigured.value = !!publicKey
  } catch { /* ignore */ }
  await refreshStatus()
})

async function togglePush() {
  if (isSubscribed.value) {
    await unsubscribe()
  } else {
    await subscribe()
  }
}



const { onSiteDomain, accountsLink } = useAccounts()
const { signOutAndLeave } = useUserSession()
// Not useAdminAction(): the page leaves straight away.
const signingOut = ref(false)
async function signOutHere() {
  signingOut.value = true
  try {
    await signOutAndLeave()
  }
  finally {
    signingOut.value = false
  }
}
const { run, isRunning, toast } = useAdminAction()

const { data, refresh: refreshSubscription } = await useFetch<AccountMembership>('/api/v1/account/subscription', {
  headers: useRequestHeaders(['cookie']),
})

const subscription = computed(() => data.value?.subscription ?? null)
const tier = computed(() => data.value?.tier ?? null)

const managingBilling = computed(() => isRunning('billing'))
const cancellingSubscription = computed(() => isRunning('cancel'))
const showCancelConfirm = ref(false)

const statusColor = computed(() => {
  switch (subscription.value?.status) {
    case 'active': return 'success'
    case 'trialing': return 'info'
    case 'past_due': return 'warning'
    case 'cancelled': return 'error'
    default: return 'neutral'
  }
})

const statusLabel = computed(() => {
  switch (subscription.value?.status) {
    case 'active': return 'Active'
    case 'trialing': return 'Trial'
    case 'past_due': return 'Past due'
    case 'cancelled': return 'Cancelled'
    case 'unpaid': return 'Unpaid'
    default: return 'No subscription'
  }
})

const canCancel = computed(() =>
  subscription.value !== null
  && !subscription.value.oneTime
  && ['active', 'trialing'].includes(subscription.value.status)
  && !subscription.value.cancelledAt,
)

// Plans on sale, offered when there's no membership, a cancelled one, or an upgrade from free/one-time.
const { data: publicTiers } = await useFetch<{ tiers: TierSummary[]; signupsDisabled: boolean }>('/api/public/memberships', { server: false })
const tiersOnSale = computed(() => publicTiers.value?.signupsDisabled ? [] : (publicTiers.value?.tiers ?? []))
const isActiveSub = computed(() => Boolean(subscription.value && tier.value && subscription.value.status !== 'cancelled'))
const upgradeTiers = computed(() => {
  if (!isActiveSub.value || !(subscription.value?.isFree || subscription.value?.oneTime)) return []
  return tiersOnSale.value.filter(t => t.id !== tier.value?.id)
})
const showMembershipCard = computed(() => Boolean(subscription.value) || tiersOnSale.value.length > 0)

async function manageBilling() {
  const res = await run(() => $fetch<{ url: string }>('/api/v1/memberships/billing-portal', {
    method: 'POST',
    body: { returnUrl: window.location.href },
  }), { errorTitle: "Couldn't open billing portal", key: 'billing' })
  if (res) window.location.href = res.url
}

async function cancelSubscription() {
  showCancelConfirm.value = false
  const wasFree = subscription.value?.isFree ?? false
  const done = await run(async () => {
    await $fetch<Record<string, unknown>>('/api/v1/account/subscription', { method: 'DELETE' })
    await refreshSubscription()
    return true
  }, { errorTitle: "Couldn't cancel subscription", key: 'cancel' })
  // Own success toast: the paid case needs a description, which successTitle can't carry.
  if (done) {
    toast.add({
      title: wasFree ? 'Subscription cancelled' : 'Cancellation scheduled',
      description: wasFree ? undefined : "You'll keep access until the end of your current billing period.",
      color: 'success',
    })
  }
}

</script>

<template>
  <div class="max-w-2xl mx-auto px-4 py-12 space-y-8">
    <div>
      <h1 class="text-2xl font-bold text-gray-900 dark:text-white">My account</h1>
      <p class="mt-1 text-sm text-gray-500 dark:text-gray-400">Manage your profile and membership</p>
    </div>

    <AccountProfileCard />

    <!-- Subscription card: only where the site sells memberships, or the person has one -->
    <UCard v-if="showMembershipCard">
      <template #header>
        <div class="flex items-center justify-between">
          <p class="text-sm font-semibold text-gray-900 dark:text-white">Membership</p>
          <UBadge :color="statusColor" variant="soft">{{ statusLabel }}</UBadge>
        </div>
      </template>

      <div v-if="isActiveSub && subscription && tier" class="space-y-4">
        <div class="flex items-start justify-between">
          <div>
            <p class="font-medium text-gray-900 dark:text-white">{{ tier.name }}</p>
            <p class="text-sm text-gray-500 dark:text-gray-400">
              {{ formatPrice(tier.price, tier.currency) }} / {{ tierIntervalLabel(tier.interval) }}
            </p>
          </div>
        </div>

        <div v-if="tier.features.length" class="space-y-1">
          <p class="text-xs font-medium text-gray-500 dark:text-gray-400 uppercase tracking-wide">Includes</p>
          <ul class="space-y-1">
            <li
              v-for="feat in tier.features"
              :key="feat"
              class="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-300"
            >
              <UIcon name="i-lucide-check" class="w-3.5 h-3.5 text-primary-500 shrink-0" />
              {{ feat }}
            </li>
          </ul>
        </div>

        <USeparator />

        <UAlert
          v-if="subscription.cancelAtPeriodEnd"
          icon="i-lucide-circle-alert"
          color="warning"
          variant="soft"
          title="Cancellation scheduled"
          :description="`Your subscription will end on ${formatDate(subscription.currentPeriodEnd)}. You'll keep access until then.`"
        />

        <div class="grid grid-cols-2 gap-4 text-sm">
          <div>
            <template v-if="subscription.oneTime || subscription.isFree">
              <p class="text-gray-400 text-xs uppercase tracking-wide">Renews</p>
              <p class="mt-0.5 text-gray-700 dark:text-gray-300">{{ subscription.oneTime ? 'Paid once, no renewal' : 'Free, no end date' }}</p>
            </template>
            <template v-else>
              <p class="text-gray-400 text-xs uppercase tracking-wide">{{ subscription.cancelAtPeriodEnd ? 'Ends' : 'Renews' }}</p>
              <p class="mt-0.5 text-gray-700 dark:text-gray-300">{{ formatDate(subscription.currentPeriodEnd) }}</p>
            </template>
          </div>
          <div v-if="subscription.status === 'cancelled' && subscription.cancelledAt">
            <p class="text-gray-400 text-xs uppercase tracking-wide">Cancelled</p>
            <p class="mt-0.5 text-gray-700 dark:text-gray-300">{{ formatDate(subscription.cancelledAt) }}</p>
          </div>
        </div>

        <div class="flex items-center gap-3 flex-wrap">
          <!-- Billing portal for managing payment method, invoices, etc. — all three
          real providers now have one; free-tier rows (isFree) have no real billing behind
          them to manage. -->
          <UButton
            v-if="!subscription.isFree && !subscription.oneTime && subscription.status !== 'cancelled'"
            variant="outline"
            icon="i-lucide-credit-card"
            :loading="managingBilling"
            @click="manageBilling"
          >
            Manage billing
          </UButton>

          <!-- Cancel button for all providers -->
          <UButton
            v-if="canCancel"
            variant="outline"
            color="error"
            icon="i-lucide-x-circle"
            :loading="cancellingSubscription"
            @click="showCancelConfirm = true"
          >
            Cancel subscription
          </UButton>
        </div>

        <template v-if="upgradeTiers.length">
          <USeparator />
          <MembershipsPaywall
            :tiers="upgradeTiers"
            heading="Switch or upgrade plan"
            subheading="Choose another plan to upgrade your membership."
          />
        </template>
      </div>

      <div v-else class="space-y-4">
        <UAlert
          v-if="subscription?.status === 'cancelled'"
          icon="i-lucide-info"
          color="neutral"
          variant="soft"
          title="Previous membership cancelled"
          :description="subscription.cancelledAt ? `Your${tier ? ` ${tier.name}` : ''} membership was cancelled on ${formatDate(subscription.cancelledAt)}.` : 'Your previous membership has ended.'"
        />
        <MembershipsPaywall
          :tiers="tiersOnSale"
          :heading="subscription?.status === 'cancelled' ? 'Resubscribe' : 'No membership yet'"
          subheading="Choose a plan to unlock members-only pages."
        />
      </div>
    </UCard>

    <!-- Cancel confirmation modal -->
    <UModal v-model:open="showCancelConfirm" title="Cancel subscription">
      <template #body>
        <div class="space-y-4">
          <p class="text-sm text-gray-600 dark:text-gray-400">
            Are you sure you want to cancel your <strong>{{ tier?.name }}</strong> subscription?
            <template v-if="subscription?.isFree">
              You will lose access to member-only content immediately.
            </template>
            <template v-else>
              You'll keep access until the end of your current billing period on {{ formatDate(subscription?.currentPeriodEnd ?? null) }}.
            </template>
          </p>
          <div class="flex justify-end gap-2">
            <UButton variant="ghost" @click="showCancelConfirm = false">Keep subscription</UButton>
            <UButton color="error" :loading="cancellingSubscription" @click="cancelSubscription">
              Yes, cancel
            </UButton>
          </div>
        </div>
      </template>
    </UModal>

    <!-- Notifications -->
    <ClientOnly>
      <UCard v-if="vapidConfigured">
        <template #header>
          <p class="text-sm font-semibold text-gray-900 dark:text-white">Notifications</p>
        </template>
        <div class="flex items-start justify-between gap-4">
          <div>
            <p class="text-sm font-medium text-gray-900 dark:text-white">Browser push notifications</p>
            <p class="text-xs text-gray-400 mt-0.5">
              <template v-if="!isSupported">Not supported in this browser.</template>
              <template v-else-if="isSubscribed">You'll receive notifications even when not on this site.</template>
              <template v-else>Get notified about new content and updates.</template>
            </p>
            <p v-if="pushError" class="text-xs text-red-500 mt-1">{{ pushError }}</p>
          </div>
          <USwitch
            :model-value="isSubscribed"
            :disabled="!isSupported || isLoading"
            :loading="isLoading"
            @update:model-value="togglePush"
          />
        </div>
      </UCard>
    </ClientOnly>

    <AccountNotifications />
    <AccountNotificationPreferences />
    <AccountPostByEmail />
    <AccountLeaveSite />

    <!-- Sign-in & security: the account itself, not this site -->
    <UCard v-if="onSiteDomain">
      <template #header>
        <p class="text-sm font-semibold text-gray-900 dark:text-white">Sign-in &amp; security</p>
      </template>
      <div class="flex items-center justify-between gap-4">
        <p class="text-xs text-gray-400">Password, passkeys, your other sites, downloading your data and deleting your account are managed on your account page.</p>
        <UButton variant="outline" size="sm" :to="accountsLink('/account')" external>Open</UButton>
      </div>
    </UCard>
    <template v-else>
      <AccountSecurityPanel />
      <AccountDataAndDeletion />
    </template>

    <!-- Members have no admin sidebar, so this was the only way to sign out (QA BUG-036). -->
    <UButton block variant="ghost" color="neutral" icon="i-lucide-log-out" :loading="signingOut" @click="signOutHere">
      Sign out
    </UButton>
  </div>
</template>

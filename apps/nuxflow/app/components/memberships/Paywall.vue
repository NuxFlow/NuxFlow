<script setup lang="ts">
import { tierCovers, tierIntervalLabel, type AccountMembership, type TierSummary } from '#shared/lib/membership-types'

const props = defineProps<{
  tiers?: TierSummary[]
  /** 'tier' = signed in with a membership that doesn't include this page. */
  reason?: 'members' | 'tier'
  requiredTier?: string | null
  /** Headline and line under it, for using the tier list outside a locked page (/account). */
  heading?: string
  subheading?: string
  /** The site's "new memberships are paused" message, when it has paused them. */
  signupsPaused?: string | null
}>()

const { loggedIn } = useUserSession()
const { signInUrl } = useAccounts()
const { run, isRunning } = useAdminAction()

const needsUpgrade = computed(() => props.reason === 'tier')
const signIn = computed(() => signInUrl(useRoute().fullPath))

// When a signed-in member hits a tier gate on a free or one-time plan, they have no
// billing portal — offer direct checkout for the qualifying tiers instead.
const { data: accountSub } = await useFetch<AccountMembership>('/api/v1/account/subscription', {
  server: false,
  immediate: false,
})
onMounted(() => {
  if (needsUpgrade.value && loggedIn.value) void refreshNuxtData()
})
watchEffect(() => {
  if (import.meta.client && needsUpgrade.value && loggedIn.value && !accountSub.value) {
    void $fetch<AccountMembership>('/api/v1/account/subscription').then((res) => { accountSub.value = res }).catch(() => {})
  }
})
const canUseBillingPortal = computed(() => {
  const s = accountSub.value?.subscription
  if (!s) return true
  return !s.isFree && !s.oneTime && s.status !== 'cancelled'
})

// For a page set to one tier, only that tier and dearer recurring ones open it.
const offered = computed(() => {
  const all = props.tiers ?? []
  const required = all.find(t => t.id === props.requiredTier)
  return required ? all.filter(t => tierCovers(t, required)) : all
})

// Not useAdminAction()'s toast-only flow for the redirect: the page leaves for the
// provider's checkout, so only a failure is reported.
const { registerUrl, onJoinReady } = useMembershipJoin()
onJoinReady(subscribe)

async function subscribe(tierId: string) {
  if (!loggedIn.value) {
    window.location.href = registerUrl(tierId)
    return
  }
  const result = await run(
    () => $fetch<{ url: string }>('/api/v1/memberships/checkout', { method: 'POST', body: { tierId, returnUrl: window.location.href } }),
    { errorTitle: "Couldn't start checkout", key: `sub:${tierId}` },
  )
  if (result?.url) window.location.href = result.url
}

// An existing member changes plan in the provider's billing portal (no second subscription).
async function changePlan() {
  const result = await run(
    () => $fetch<{ url: string }>('/api/v1/memberships/billing-portal', { method: 'POST', body: { returnUrl: window.location.href } }),
    { errorTitle: "Couldn't open billing", key: 'portal' },
  )
  if (result?.url) window.location.href = result.url
}
</script>

<template>
  <div class="max-w-2xl mx-auto text-center space-y-6 py-12">
    <div class="inline-flex items-center justify-center w-14 h-14 rounded-full bg-gray-100 dark:bg-gray-800">
      <UIcon name="i-lucide-lock" class="w-7 h-7 text-gray-400" />
    </div>

    <div v-if="needsUpgrade && canUseBillingPortal" class="space-y-3">
      <h2 class="text-xl font-bold text-gray-900 dark:text-white">Your membership doesn't include this page</h2>
      <p class="text-sm text-gray-500">
        It's for {{ offered.map(t => t.name).join(' or ') || 'another membership' }}. Change your plan to open it.
      </p>
      <UButton icon="i-lucide-arrow-up-circle" :loading="isRunning('portal')" @click="changePlan">Change my plan</UButton>
    </div>

    <template v-else>
      <div>
        <h2 class="text-xl font-bold text-gray-900 dark:text-white">{{ needsUpgrade ? 'Upgrade your membership' : (heading ?? 'Members only') }}</h2>
        <p class="text-sm text-gray-500 mt-1">
          {{ needsUpgrade ? `This page is for ${offered.map(t => t.name).join(' or ') || 'another membership'}.` : (subheading ?? 'Subscribe to access this content.') }}
          <template v-if="!loggedIn">Already a member? <a :href="signIn" class="text-primary-600 dark:text-primary-400 underline">Sign in</a>.</template>
        </p>
      </div>

      <UAlert v-if="signupsPaused" color="neutral" variant="soft" icon="i-lucide-pause-circle" :description="signupsPaused" class="text-left" />

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 text-left">
        <div
          v-for="tier in offered"
          :key="tier.id"
          class="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-700 p-5 space-y-3"
        >
          <div>
            <p class="font-semibold text-gray-900 dark:text-white">{{ tier.name }}</p>
            <p class="text-2xl font-bold text-primary-500 mt-1">
              {{ formatPrice(tier.price, tier.currency) }}
              <span class="text-sm font-normal text-gray-400">/ {{ tierIntervalLabel(tier.interval) }}</span>
            </p>
          </div>
          <ul class="space-y-1">
            <li v-for="feat in tier.features" :key="feat" class="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
              <UIcon name="i-lucide-check" class="w-3.5 h-3.5 text-primary-500 shrink-0" />
              {{ feat }}
            </li>
          </ul>
          <UButton v-if="!signupsPaused" block :loading="isRunning(`sub:${tier.id}`)" @click="subscribe(tier.id)">Subscribe</UButton>
        </div>
      </div>
    </template>
  </div>
</template>

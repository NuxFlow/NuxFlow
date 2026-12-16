<script setup lang="ts">
import type { HostingSignupInfo, PublicHostingPlan, SubdomainCheck } from '#shared/lib/hosting-types'
import { formatMoney as formatMinorMoney } from '#shared/lib/money'
import { slugify } from '#shared/lib/slug'
import type { StarterSummary } from '#shared/lib/starters'
// Hosting sign-up, on the accounts origin: choose a plan, a name and an address, then pay
// through Stripe Checkout. Someone without an account creates one here first (the only
// place passwords are typed), signs in, and comes straight back to this form.
definePageMeta({ layout: false, authWide: true })
useHead({ title: 'Start your site' })


const { isAccountsHost, accountsLink } = useAccounts()
if (!isAccountsHost) await navigateTo(accountsLink('/account/hosting/new'), { external: true })

const route = useRoute()
const { loggedIn, user } = useUserSession()
const { data } = await useFetch<HostingSignupInfo>('/api/accounts/hosting', {
  default: () => ({ enabled: false, signupsOpen: false, sitesDomain: null, plans: [], termsUrl: null }),
})
const plans = computed(() => data.value.plans)

const hasYearly = computed(() => plans.value.some(p => p.priceYearly != null))
const interval = ref<'month' | 'year'>(route.query.interval === 'year' ? 'year' : 'month')
const planId = ref<string>(typeof route.query.plan === 'string' ? route.query.plan : '')
const selected = computed(() => plans.value.find(p => p.id === planId.value) ?? null)

function priceFor(plan: PublicHostingPlan): number | null {
  return interval.value === 'year' ? plan.priceYearly : plan.priceMonthly
}
watch(interval, () => {
  // A plan without a price at the new interval can't stay selected.
  if (selected.value && priceFor(selected.value) == null) planId.value = ''
})

const money = formatPrice

function gb(bytes: number): string {
  const v = bytes / 1024 ** 3
  return v >= 1 ? `${+v.toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`
}

function features(plan: PublicHostingPlan): string[] {
  const l = plan.limits
  const f = plan.features
  const out: string[] = []
  out.push(l.maxStorageBytes == null ? 'Unlimited storage' : `${gb(l.maxStorageBytes)} storage`)
  out.push(l.maxContentItems == null ? 'Unlimited pages and posts' : `${l.maxContentItems.toLocaleString()} pages and posts`)
  out.push(l.maxTeamMembers == null ? 'Unlimited team members' : `${l.maxTeamMembers} team ${l.maxTeamMembers === 1 ? 'member' : 'members'}`)
  if (l.maxSiteMembers !== 0) out.push(l.maxSiteMembers == null ? 'Unlimited site members' : `Up to ${l.maxSiteMembers.toLocaleString()} site members`)
  if (l.maxEmailsPerMonth !== 0) out.push(l.maxEmailsPerMonth == null ? 'Unlimited emails a month' : `${l.maxEmailsPerMonth.toLocaleString()} emails a month`)
  if (l.maxInboundEmailsPerMonth !== 0) out.push(l.maxInboundEmailsPerMonth == null ? 'Unlimited received emails' : `${l.maxInboundEmailsPerMonth.toLocaleString()} received emails a month`)
  // maxAiCallsPerMonth holds AI credits (ai-allowance.ts). Own-key AI is always available,
  // but only when the plan includes the AI tools at all.
  if (!f || f.modules.includes('ai')) out.push(l.maxAiCallsPerMonth === 0
    ? 'AI tools with your own AI key'
    : l.maxAiCallsPerMonth == null ? 'Built-in AI tools' : `Built-in AI tools (${l.maxAiCallsPerMonth.toLocaleString()} credits a month)`)
  if (l.maxVideoMinutes !== 0 && l.maxVideoMinutesWatchedPerMonth !== 0) {
    out.push(l.maxVideoMinutes == null ? 'Video hosting' : `${l.maxVideoMinutes.toLocaleString()} video minutes stored`)
  }
  if (f?.shop) {
    out.push(l.maxProducts == null ? 'Online shop (unlimited products)' : `Online shop (up to ${l.maxProducts.toLocaleString()} products)`)
  }
  if (f?.chatbot) {
    out.push(l.maxChatCreditsPerMonth == null ? 'Website chatbot' : `Website chatbot (${l.maxChatCreditsPerMonth.toLocaleString()} credits a month)`)
  }
  if (f?.modules?.includes('events')) out.push('Events & class passes')
  if (f?.modules?.includes('appointments')) out.push('1-on-1 appointments')
  if (f?.modules?.includes('memberships')) out.push('Paid memberships')
  if (f?.modules?.includes('multilingual')) out.push('Multilingual translations')
  if (f?.modules?.includes('inbox')) out.push('Team inbox')
  if (f?.modules?.includes('mailing_list')) out.push('Mailing list')
  if (f?.modules?.includes('developer')) out.push('API keys, webhooks & custom types')
  if (f?.imageTransformations) out.push('Automatic image resizing')
  if (f?.euStorage) out.push('EU data storage, if you want it')
  if (f?.modules?.includes('plugins') && l.maxPlugins !== 0) {
    out.push(l.maxPlugins == null ? 'Plugins' : `Up to ${l.maxPlugins} ${l.maxPlugins === 1 ? 'plugin' : 'plugins'}`)
  }
  if (l.maxCustomDomains !== 0 && data.value.customDomains !== false) out.push(l.maxCustomDomains === 1 ? 'Connect your own domain' : l.maxCustomDomains == null ? 'Connect your own domains' : `Up to ${l.maxCustomDomains} of your own domains`)
  out.push('Free SSL, backups you can take with you')
  return out
}

// ── Site details ──────────────────────────────────────────────────────────────
// Prefilled from the query, so choices survive the round trip through sign-in.
const siteName = ref(typeof route.query.name === 'string' ? route.query.name.slice(0, 100) : '')
const subdomain = ref(typeof route.query.sub === 'string' ? route.query.sub.slice(0, 32) : '')
const subdomainTouched = ref(!!subdomain.value)
// Starter sites: the built-in ones plus the starter catalog (shared with the setup wizard).
const { data: starterData } = await useFetch<{ starters: StarterSummary[] }>('/api/v1/setup/starters')
const starters = computed(() => starterData.value?.starters ?? [])
const template = ref<string>(typeof route.query.template === 'string' ? route.query.template : 'landing')
watch(starters, (list) => {
  if (list.length && !list.some(s => s.id === template.value)) template.value = list.find(s => s.source === 'builtin')?.id ?? list[0]!.id
}, { immediate: true })

function subdomainFor(name: string): string {
  return slugify(name).slice(0, 32).replace(/-+$/, '')
}
watch(siteName, (name) => {
  if (!subdomainTouched.value) subdomain.value = subdomainFor(name)
})

// Where the site's data is kept, on a plan that offers the choice. The EU is only ever
// sent when the chosen plan includes it; checkout refuses it if no EU place has room.
// Until someone chooses, visitors in the UK and Europe start on the EU when it's possible.
// That automatic pick never warns or blocks payment; only a choice they made does.
const chosenLocation = ref<'standard' | 'eu' | null>(route.query.data === 'eu' || route.query.data === 'standard' ? route.query.data : null)
const euAvailable = computed(() => data.value.euStorageAvailable === true)
const offersEu = computed(() => selected.value?.features.euStorage === true)
const suggestedEu = computed(() => chosenLocation.value === null && data.value.suggestEuStorage === true && offersEu.value && euAvailable.value)
const dataLocation = computed<'standard' | 'eu'>({
  get: () => chosenLocation.value ?? (suggestedEu.value ? 'eu' : 'standard'),
  set: (value) => { chosenLocation.value = value },
})
const wantsEu = computed(() => dataLocation.value === 'eu')
const storageOptions = computed(() => [
  { value: 'standard', label: 'Standard', description: 'We choose the location, which may be outside the UK and EU.' },
  {
    value: 'eu',
    label: 'In the EU',
    description: euAvailable.value
      ? 'Your site\'s database and files are stored in the EU. Your account and billing details, and anything you send to AI tools or by email, aren\'t covered.'
      : 'Not available right now. Please check back soon.',
    disabled: !euAvailable.value,
  },
])

const availability = ref<SubdomainCheck | null>(null)
const checking = ref(false)
let checkTimer: ReturnType<typeof setTimeout> | undefined
async function checkAvailability(value: string) {
  try {
    availability.value = await $fetch<SubdomainCheck>('/api/accounts/hosting/subdomain', { query: { name: value } })
  } catch {
    availability.value = null
  } finally {
    checking.value = false
  }
}
watch(subdomain, (value) => {
  availability.value = null
  clearTimeout(checkTimer)
  if (!value) return
  checking.value = true
  checkTimer = setTimeout(() => checkAvailability(value), 400)
})
onMounted(() => {
  if (subdomain.value) {
    checking.value = true
    void checkAvailability(subdomain.value)
  }
})

// ── Account (when signed out) ─────────────────────────────────────────────────
const account = reactive({ name: '', email: '', password: '' })
const registering = ref(false)
const registerError = ref('')
// Turnstile, when the operator has it on for sign-in (this is the same accounts domain).
const {
  siteKey: captchaSiteKey,
  token: captchaToken,
  widget: captchaWidget,
  ready: captchaReady,
  fetchOptions: captchaFetchOptions,
  reset: resetCaptcha,
} = await useSignInCaptcha()
const signInLink = computed(() => {
  const back = new URLSearchParams({ interval: interval.value, template: template.value })
  if (planId.value) back.set('plan', planId.value)
  if (siteName.value) back.set('name', siteName.value)
  if (subdomain.value) back.set('sub', subdomain.value)
  if (chosenLocation.value) back.set('data', chosenLocation.value)
  return `/login?${new URLSearchParams({ next: `/account/hosting/new?${back}` })}`
})

async function createAccount() {
  registering.value = true
  registerError.value = ''
  try {
    await $fetch<{ success: boolean }>('/api/accounts/hosting/register', { method: 'POST', body: account, ...captchaFetchOptions() })
    // Sign in (with the password just chosen), then back to this form.
    await navigateTo(signInLink.value)
  } catch (e: unknown) {
    registerError.value = getErrorMessage(e, 'Could not create your account')
  } finally {
    registering.value = false
    // Each token works once.
    resetCaptcha()
  }
}

// ── Checkout ──────────────────────────────────────────────────────────────────
const paying = ref(false)
const payError = ref('')
const promoInput = ref(typeof route.query.promo === 'string' ? route.query.promo.trim() : '')
const appliedPromo = ref<{ code: string; percentOff: number | null; amountOff: number | null; currency: string | null; duration: string; durationInMonths: number | null } | null>(null)
const promoChecking = ref(false)
const promoError = ref('')

async function applyPromo() {
  const code = promoInput.value.trim()
  if (!code) {
    appliedPromo.value = null
    promoError.value = ''
    return
  }
  promoChecking.value = true
  promoError.value = ''
  try {
    appliedPromo.value = await $fetch<typeof appliedPromo.value>('/api/accounts/hosting/promo', { query: { code } })
  }
  catch (e: unknown) {
    appliedPromo.value = null
    promoError.value = getErrorMessage(e, 'Invalid promotion code')
  }
  finally {
    promoChecking.value = false
  }
}

onMounted(() => {
  if (promoInput.value) void applyPromo()
})

function promoSummary(p: NonNullable<typeof appliedPromo.value>): string {
  const disc = p.percentOff != null
    ? `${p.percentOff}% off`
    : p.amountOff != null && p.currency
      ? `${formatMinorMoney(p.amountOff, p.currency)} off`
      : 'Discount applied'
  if (p.duration === 'forever') return `${disc} forever`
  if (p.duration === 'repeating' && p.durationInMonths) return `${disc} for ${p.durationInMonths} months`
  return `${disc} on first payment`
}

// The operator's terms, when they've set a link (Super Admin → Platform → Customer sign-up).
const termsUrl = computed(() => data.value?.termsUrl ?? null)
const acceptTerms = ref(false)
const canPay = computed(() => loggedIn.value && !!selected.value && priceFor(selected.value) != null && siteName.value.trim().length > 0 && availability.value?.available === true && (!termsUrl.value || acceptTerms.value)
  // Never quietly sell standard storage to someone who chose the EU.
  && (!wantsEu.value || (offersEu.value && euAvailable.value)))

async function continueToPayment() {
  if (!selected.value) return
  paying.value = true
  payError.value = ''
  try {
    const { url } = await $fetch<{ url: string }>('/api/accounts/hosting/checkout', {
      method: 'POST',
      body: {
        planId: selected.value.id,
        interval: interval.value,
        subdomain: subdomain.value,
        siteName: siteName.value,
        template: template.value,
        acceptTerms: acceptTerms.value,
        ...(wantsEu.value ? { dataLocation: 'eu' } : {}),
        ...(appliedPromo.value ? { promoCode: appliedPromo.value.code } : {}),
      },
    })
    window.location.href = url
  } catch (e: unknown) {
    payError.value = getErrorMessage(e, 'Could not start the payment')
    paying.value = false
  }
}
</script>

<template>
  <NuxtLayout name="auth">
    <div class="space-y-6">
      <div class="text-center space-y-1">
        <h1 class="text-2xl sm:text-3xl font-bold text-gray-900 dark:text-white">Start your website</h1>
        <p class="text-sm text-gray-500">Pick a plan, choose your address, and your site is ready in seconds. Cancel any time.</p>
      </div>

      <UCard v-if="data.enabled && !data.signupsOpen">
        <div class="text-center py-6 space-y-2">
          <p class="font-medium text-gray-900 dark:text-white">New sign-ups are paused</p>
          <p class="text-sm text-gray-500">We're not taking new sites at the moment. Please check back soon.</p>
          <UButton v-if="loggedIn" to="/account/hosting" variant="link">Go to My hosting</UButton>
        </div>
      </UCard>

      <UCard v-else-if="!data.enabled || !plans.length">
        <div class="text-center py-6 space-y-2">
          <p class="font-medium text-gray-900 dark:text-white">Sign-up isn't open yet</p>
          <p class="text-sm text-gray-500">Please check back soon.</p>
          <UButton v-if="loggedIn" to="/account/hosting" variant="link">Go to My hosting</UButton>
        </div>
      </UCard>

      <template v-else>
        <!-- 1. Plan -->
        <section class="space-y-3">
          <div class="flex flex-wrap items-center justify-between gap-3">
            <h2 class="font-semibold text-gray-900 dark:text-white">1. Choose a plan</h2>
            <div v-if="hasYearly" class="inline-flex rounded-lg bg-gray-100 dark:bg-gray-800 p-1 text-sm">
              <button type="button" class="px-3 py-1 rounded-md" :class="interval === 'month' ? 'bg-white dark:bg-gray-900 shadow-sm font-medium' : 'text-gray-500'" @click="interval = 'month'">Monthly</button>
              <button type="button" class="px-3 py-1 rounded-md" :class="interval === 'year' ? 'bg-white dark:bg-gray-900 shadow-sm font-medium' : 'text-gray-500'" @click="interval = 'year'">Yearly</button>
            </div>
          </div>
          <div class="grid gap-3 md:grid-cols-3">
            <button
              v-for="plan in plans"
              :key="plan.id"
              type="button"
              :disabled="priceFor(plan) == null"
              class="text-left rounded-xl border-2 bg-white/80 dark:bg-gray-900/80 p-4 transition disabled:opacity-40 disabled:cursor-not-allowed"
              :class="planId === plan.id ? 'border-primary-500 ring-2 ring-primary-500/20' : 'border-gray-200 dark:border-gray-800 hover:border-gray-300'"
              :aria-pressed="planId === plan.id"
              @click="planId = plan.id"
            >
              <div class="flex items-center justify-between gap-2">
                <p class="font-semibold text-gray-900 dark:text-white">{{ plan.name }}</p>
                <UBadge v-if="plan.priceText" size="sm" variant="subtle">{{ plan.priceText }}</UBadge>
              </div>
              <p class="mt-2 text-2xl font-bold text-gray-900 dark:text-white">
                <template v-if="priceFor(plan) != null">{{ money(priceFor(plan)!, plan.currency) }}<span class="text-sm font-normal text-gray-500"> / {{ interval }}</span></template>
                <span v-else class="text-sm font-normal text-gray-500">Not available {{ interval === 'year' ? 'yearly' : 'monthly' }}</span>
              </p>
              <p v-if="plan.trialDays" class="text-xs text-primary-600 dark:text-primary-400 font-medium mt-1">{{ plan.trialDays }} days free</p>
              <p v-if="plan.description" class="text-sm text-gray-500 mt-2">{{ plan.description }}</p>
              <ul class="mt-3 space-y-1">
                <li v-for="f in features(plan)" :key="f" class="flex gap-2 text-sm text-gray-600 dark:text-gray-300">
                  <UIcon name="i-lucide-check" class="size-4 text-primary-500 shrink-0 mt-0.5" />{{ f }}
                </li>
              </ul>
            </button>
          </div>
        </section>

        <!-- 2. Site -->
        <UCard>
          <div class="space-y-4">
            <h2 class="font-semibold text-gray-900 dark:text-white">2. Your site</h2>
            <UFormField label="Site name" help="You can change this later.">
              <UInput v-model="siteName" placeholder="The Corner Café" class="w-full" maxlength="100" />
            </UFormField>
            <UFormField label="Address">
              <div class="flex items-center gap-2">
                <UInput v-model="subdomain" placeholder="cornercafe" class="flex-1" maxlength="32" autocomplete="off" @input="subdomainTouched = true" />
                <span class="text-sm text-gray-500 shrink-0">.{{ data.sitesDomain }}</span>
              </div>
              <p v-if="checking" class="text-xs text-gray-400 mt-1">Checking…</p>
              <p v-else-if="availability?.available" class="text-xs text-green-600 dark:text-green-400 mt-1">{{ availability.domain }} is available</p>
              <p v-else-if="availability" class="text-xs text-red-600 dark:text-red-400 mt-1">{{ availability.reason }}</p>
              <p class="text-xs text-gray-400 mt-1">Want your own domain, like cornercafe.co.uk? You can connect one later.</p>
            </UFormField>
            <UFormField
              v-if="offersEu"
              label="Store my site's data"
              :help="suggestedEu ? 'We\'ve picked the EU because you seem to be in the UK or Europe. You can change it.' : undefined"
            >
              <URadioGroup v-model="dataLocation" :items="storageOptions" />
            </UFormField>
            <UAlert
              v-if="wantsEu && selected && !(offersEu && euAvailable)"
              color="warning"
              variant="soft"
              icon="i-lucide-map-pin"
              :description="offersEu ? 'EU data storage isn\'t available right now. Choose standard storage, or come back later.' : `You chose EU data storage, but the ${selected.name} plan doesn't include it.`"
              :actions="[{ label: 'Use standard storage', color: 'neutral', variant: 'outline', onClick: () => { dataLocation = 'standard' } }]"
            />
            <div>
              <p class="text-sm font-medium text-gray-900 dark:text-white mb-2">Start with</p>
              <div class="max-h-[32rem] overflow-y-auto pr-1">
                <StarterPicker :starters="starters" :selected="template" compact @select="template = $event" />
              </div>
              <p class="text-xs text-gray-400 mt-2">You can switch to another starter site at any time from your site's admin.</p>
            </div>
          </div>
        </UCard>

        <!-- 3. Account + pay -->
        <UCard>
          <div class="space-y-4">
            <h2 class="font-semibold text-gray-900 dark:text-white">3. {{ loggedIn ? 'Payment' : 'Your account' }}</h2>

            <template v-if="!loggedIn">
              <p class="text-sm text-gray-500">
                Create an account to manage your site and billing.
                Already have one? <NuxtLink :to="signInLink" class="text-primary-500 hover:underline">Sign in</NuxtLink>.
              </p>
              <div class="grid gap-3 sm:grid-cols-3">
                <UFormField label="Your name"><UInput v-model="account.name" autocomplete="name" class="w-full" /></UFormField>
                <UFormField label="Email"><UInput v-model="account.email" type="email" autocomplete="email" class="w-full" /></UFormField>
                <UFormField label="Password" help="At least 8 characters"><UInput v-model="account.password" type="password" autocomplete="new-password" class="w-full" /></UFormField>
              </div>
              <NuxtTurnstile v-if="captchaSiteKey" ref="captchaWidget" v-model="captchaToken" :site-key="captchaSiteKey" />
              <UAlert v-if="registerError" color="error" variant="soft" :description="registerError" />
              <UButton block size="lg" :loading="registering" :disabled="!account.name || !account.email || account.password.length < 8 || !captchaReady" @click="createAccount">
                Create account and continue
              </UButton>
              <p class="text-xs text-gray-400 text-center">You'll sign in once, then come straight back here. Your choices above are kept.</p>
            </template>

            <template v-else>
              <p class="text-sm text-gray-500">
                Signed in as <strong class="text-gray-900 dark:text-white">{{ user?.email }}</strong>.
                <template v-if="selected?.trialDays">Your card is needed now, but you won't be charged for {{ selected.trialDays }} days.</template>
                Payment is handled securely by Stripe.
              </p>
              <UFormField label="Promotion code (optional)">
                <div class="flex gap-2">
                  <UInput v-model="promoInput" placeholder="e.g. BLACKFRIDAY50" class="flex-1" autocomplete="off" @keyup.enter.prevent="applyPromo" />
                  <UButton variant="soft" color="neutral" :loading="promoChecking" @click="applyPromo">Apply</UButton>
                </div>
                <p v-if="appliedPromo" class="text-xs text-green-600 dark:text-green-400 mt-1">
                  Code <strong>{{ appliedPromo.code }}</strong>: {{ promoSummary(appliedPromo) }}
                </p>
                <p v-else-if="promoError" class="text-xs text-red-600 dark:text-red-400 mt-1">{{ promoError }}</p>
              </UFormField>
              <UCheckbox v-if="termsUrl" v-model="acceptTerms">
                <template #label>
                  I agree to the <a :href="termsUrl" target="_blank" rel="noopener" class="text-primary-500 hover:underline">terms of service</a>
                </template>
              </UCheckbox>
              <UAlert v-if="payError" color="error" variant="soft" :description="payError" />
              <UButton block size="lg" :loading="paying" :disabled="!canPay" trailing-icon="i-lucide-arrow-right" @click="continueToPayment">
                Continue to payment
              </UButton>
              <p v-if="!canPay" class="text-xs text-gray-400 text-center">Choose a plan, a site name and an available address first{{ termsUrl ? ', and agree to the terms' : '' }}.</p>
            </template>
          </div>
        </UCard>
      </template>
    </div>
  </NuxtLayout>
</template>

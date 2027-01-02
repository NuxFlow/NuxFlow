<script setup lang="ts">
// '@nuxflow/canvas/consent', not the package root — see the comment in
// server/plugins/site-settings-resolver.ts on why importing this utility elsewhere in
// the app always goes through this dedicated subpath rather than the root barrel.
import { GDPR_BLOCK_STATE_KEY, STATS_COUNTED_STATE_KEY, hasOptedOutOfStats, isGpcEnabled, readConsentCookie, setStatsOptOut, writeConsentCookie } from '@nuxflow/canvas/consent'
import { COOKIE_SETTINGS_HASH, DEFAULT_COOKIE_BANNER, cookieBannerApplies, cookieBannerPolicyVersion } from '#shared/lib/cookie-banner'
import type { PublicSite } from '#shared/lib/public-site-types'

// The site's cookie banner (Settings → Cookies). Mounted inside <ClientOnly> in the default
// layout, so it can read the consent cookie and the page's own markers directly.
//
// - A real choice: nothing optional runs before someone accepts, and "Reject optional" is as
//   easy as "Accept all" (no "by continuing you agree").
// - Shown when it applies (cookieBannerApplies(): 'always', or 'auto' while the server held
//   this page's custom code back for a visitor in the EU/UK) and no choice is stored yet.
// - Reopened by any link to #cookie-settings (the footer has one), so a visitor can change
//   their mind. Taking consent back reloads the page: code that already ran can't be unloaded.
// - The site's own visitor statistics (no cookies, so no consent) are on until someone
//   objects. The panel has a switch for them, and where no banner applies "Cookie settings"
//   opens the panel with only that switch.
// - A page with its own GDPR block (CanvasBlockGdpr) sets a flag first and this stays away;
//   both write the same nuxflow_consent cookie.

const { data: site } = usePublicSite()
const banner = computed(() => site.value?.cookieBanner ?? DEFAULT_COOKIE_BANNER)
const gdprBlockPresent = useState(GDPR_BLOCK_STATE_KEY, () => false)

const consent = ref(readConsentCookie())
const open = ref(false)
const choosing = ref(false)
const analytics = ref(false)
const marketing = ref(false)
const stats = ref(true)

const { t } = usePublicText()
const statsCounted = computed(() => Boolean(site.value?.pageViews))
const statsCountedState = useState(STATS_COUNTED_STATE_KEY, () => false)
watch(statsCounted, (yes) => { statsCountedState.value = yes }, { immediate: true })

const applies = computed(() => !gdprBlockPresent.value && cookieBannerApplies(banner.value, document.documentElement))
const policyExternal = computed(() => banner.value.policyUrl.startsWith('https://'))

watch(applies, (yes) => {
  if (!yes || consent.value) return
  if (banner.value.respectGpc !== false && isGpcEnabled()) {
    consent.value = writeConsentCookie(false, false, { policyVersion: cookieBannerPolicyVersion(banner.value) })
    return
  }
  stats.value = !hasOptedOutOfStats()
  open.value = true
}, { immediate: true })

const canReopen = computed(() => !gdprBlockPresent.value && (applies.value || statsCounted.value))

function reopen() {
  // A GDPR Banner block on the page handles #cookie-settings itself; opening this panel
  // as well put two consent panels on top of each other (QA BUG-010).
  if (!canReopen.value) return
  stats.value = !hasOptedOutOfStats()
  analytics.value = consent.value?.analytics ?? false
  marketing.value = consent.value?.marketing ?? false
  // With no banner, or a choice already made, straight to the switches.
  choosing.value = !applies.value || Boolean(consent.value)
  open.value = true
}

function close() {
  open.value = false
  choosing.value = false
}

function saveStats() {
  if (statsCounted.value) setStatsOptOut(!stats.value)
  close()
}

function acceptAll() {
  stats.value = true
  save(true, true)
}

function save(allowAnalytics: boolean, allowMarketing: boolean) {
  const prev = consent.value
  const next = writeConsentCookie(allowAnalytics, allowMarketing, {
    policyVersion: cookieBannerPolicyVersion(banner.value),
  })
  consent.value = next
  saveStats()
  // Code that already ran for a category can't be switched off in place; a reload leaves it out.
  const revoked = Boolean((prev?.analytics && !next.analytics) || (prev?.marketing && !next.marketing))
  if (revoked) window.location.reload()
}

// While there's a choice to change, a small "Cookie settings" button stays in the corner — unless the page
// already shows a link to #cookie-settings (the footer, or a link the owner added to a menu).
// A hidden link doesn't count: Settings → Appearance can hide the footer on some pages.
const pageHasLink = ref(false)
function checkPageLink() {
  const links = document.querySelectorAll(`a[href$="${COOKIE_SETTINGS_HASH}"]:not([data-nuxflow-cookie-pill])`)
  pageHasLink.value = [...links].some(link => link.getClientRects().length > 0)
}
// Once the new page is in place, not when the address changes: until then the old page's links are still there.
const stopPageHook = useNuxtApp().hook('page:finish', () => nextTick(checkPageLink))
const showPill = computed(() => canReopen.value && !open.value && !pageHasLink.value && (statsCounted.value || Boolean(consent.value)))

function onClick(e: MouseEvent) {
  const link = (e.target as Element | null)?.closest?.('a[href]')
  if (!link || !link.getAttribute('href')?.endsWith(COOKIE_SETTINGS_HASH) || !canReopen.value) return
  e.preventDefault()
  reopen()
}

onMounted(() => {
  document.addEventListener('click', onClick)
  // After a tick, so a GDPR Banner block on the page has said it's there.
  if (window.location.hash === COOKIE_SETTINGS_HASH) void nextTick(reopen)
  checkPageLink()
})
onBeforeUnmount(() => {
  stopPageHook()
  document.removeEventListener('click', onClick)
})
</script>

<template>
  <Transition
    enter-active-class="transition-transform duration-300"
    enter-from-class="translate-y-full"
    leave-active-class="transition-transform duration-300"
    leave-to-class="translate-y-full"
  >
    <section
      v-if="open"
      data-nuxflow-bottom-bar
      data-testid="cookie-banner"
      aria-label="Cookie choices"
      class="nuxflow-cookie-banner fixed bottom-0 left-0 right-0 z-50 p-4 bg-white dark:bg-gray-900 border-t border-gray-200 dark:border-gray-700 shadow-lg"
    >
      <div class="max-w-4xl mx-auto space-y-3">
        <!-- Stacked on phones (message, then the buttons in a row): side by side, the message
             was squeezed into a narrow column and the banner covered half the screen (QA BUG-044). -->
        <div class="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-4">
          <p class="sm:flex-1 text-sm text-gray-700 dark:text-gray-300 min-w-0">
            {{ applies ? banner.message : t('visitorStatsInfo') }}
            <template v-if="banner.policyUrl">
              <a v-if="policyExternal" :href="banner.policyUrl" target="_blank" rel="noopener" class="text-primary-600 dark:text-primary-400 hover:underline ml-1">{{ banner.policyLabel }}</a>
              <NuxtLink v-else :to="banner.policyUrl" class="text-primary-600 dark:text-primary-400 hover:underline ml-1">{{ banner.policyLabel }}</NuxtLink>
            </template>
          </p>
          <div v-if="!choosing" class="flex gap-2 sm:shrink-0 flex-wrap">
            <UButton size="sm" variant="ghost" color="neutral" @click="choosing = true">{{ banner.chooseLabel }}</UButton>
            <UButton size="sm" variant="outline" color="neutral" @click="save(false, false)">{{ banner.rejectLabel }}</UButton>
            <UButton size="sm" variant="outline" color="neutral" @click="acceptAll">{{ banner.acceptLabel }}</UButton>
          </div>
        </div>
        <div v-if="choosing" class="flex items-end gap-4 flex-wrap border-t border-gray-100 dark:border-gray-800 pt-3">
          <div class="flex-1 min-w-0 space-y-2 text-sm text-gray-700 dark:text-gray-300">
            <label v-if="applies" class="flex items-start gap-2">
              <input type="checkbox" checked disabled class="mt-0.5 rounded">
              <span><span class="font-medium">Necessary</span> — needed for the site to work. Always on.</span>
            </label>
            <label v-if="statsCounted" class="flex items-start gap-2 cursor-pointer">
              <input v-model="stats" type="checkbox" class="mt-0.5 rounded" data-testid="visitor-stats">
              <span><span class="font-medium">{{ t('visitorStats') }}</span><template v-if="applies"> — {{ t('visitorStatsInfo') }}</template></span>
            </label>
            <label v-if="applies" class="flex items-start gap-2 cursor-pointer">
              <input v-model="analytics" type="checkbox" class="mt-0.5 rounded">
              <span><span class="font-medium">Analytics</span> — help understand how the site is used.</span>
            </label>
            <label v-if="applies" class="flex items-start gap-2 cursor-pointer">
              <input v-model="marketing" type="checkbox" class="mt-0.5 rounded">
              <span><span class="font-medium">Marketing</span> — used for ads and measuring them.</span>
            </label>
          </div>
          <div v-if="applies" class="flex gap-2 shrink-0">
            <UButton size="sm" variant="outline" color="neutral" @click="save(false, false)">{{ banner.rejectLabel }}</UButton>
            <UButton size="sm" variant="outline" color="neutral" @click="acceptAll">{{ banner.acceptLabel }}</UButton>
            <UButton size="sm" @click="save(analytics, marketing)">{{ t('saveChoices') }}</UButton>
          </div>
          <div v-else class="flex gap-2 shrink-0">
            <UButton size="sm" variant="outline" color="neutral" @click="close">{{ t('close') }}</UButton>
            <UButton size="sm" @click="saveStats">{{ t('saveChoices') }}</UButton>
          </div>
        </div>
      </div>
    </section>
  </Transition>
  <a
    v-if="showPill"
    :href="COOKIE_SETTINGS_HASH"
    data-nuxflow-cookie-pill
    class="nuxflow-cookie-settings fixed bottom-3 left-3 z-40 text-xs px-2.5 py-1 rounded-full bg-white/90 dark:bg-gray-900/90 border border-gray-200 dark:border-gray-700 text-gray-600 dark:text-gray-300 shadow-sm hover:text-gray-900 dark:hover:text-white"
  >{{ t('cookieSettings') }}</a>
</template>

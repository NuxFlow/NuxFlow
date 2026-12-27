<script setup lang="ts">
import { accentOr, THEME_ON_ACCENT } from '../utils/theme-colors'
import { ref, onMounted, onUnmounted, computed } from 'vue'
import type { SpacingValue } from '../types'
import { safeHref } from '../utils/sanitize-html'
import { spacingToCss } from '../utils/spacing'
import { readConsentCookie, writeConsentCookie, isGdprCountry, isGpcEnabled, GDPR_BLOCK_STATE_KEY, STATS_COUNTED_STATE_KEY, hasOptedOutOfStats, setStatsOptOut } from '../utils/consent'

declare const useState: <T>(key: string, init?: () => T) => { value: T }
declare const useRequestEvent: () => unknown

// Nuxt/Vite inject `server`/`client` onto `import.meta` at build time; this package has
// no Nuxt dependency to pull in that ambient type augmentation, so it's declared locally
// instead of casting `import.meta` to `any` at the call site. Must match Nuxt's own
// declaration (nuxt/dist/app/types/augments.d.ts: `server: boolean;`, no `readonly`, not
// optional) exactly — TS requires every declaration of the same interface member to agree
// when this file is type-checked as part of the full app (which already has Nuxt's own
// declaration in scope), not just when packages/canvas is type-checked standalone.
declare global {
  interface ImportMeta {
    server: boolean
  }
}

const props = withDefaults(defineProps<{
  text?: string
  acceptLabel?: string
  declineLabel?: string
  policyLabel?: string
  policyUrl?: string
  bgColor?: string
  textColor?: string
  btnColor?: string
  padding?: SpacingValue
  targeting?: 'everyone' | 'gdpr-only'
  showPreferences?: boolean
  preferencesLabel?: string
}>(), {
  text: 'We use cookies to improve your experience and analyze site traffic.',
  acceptLabel: 'Accept All',
  declineLabel: 'Essential only',
  policyLabel: 'Privacy Policy',
  policyUrl: '/privacy',
  bgColor: '#0f172a',
  textColor: '#ffffff',
  btnColor: '',
  targeting: 'gdpr-only',
  showPreferences: true,
  preferencesLabel: 'Manage Preferences',
  padding: undefined,
})

// Tells the global cookie-consent banner (apps/nuxflow/app/components/public/
// CookieConsent.vue) that this page already has its own, more granular consent UI, so
// it doesn't render a second banner with a separate consent record on top of this one.
// Set synchronously here (not in onMounted) so it's part of the SSR payload before the
// layout's <ClientOnly> mounts the global banner on the client — see the comment on
// that component for why this ordering is safe regardless of which one mounts first.
useState(GDPR_BLOCK_STATE_KEY, () => false).value = true

const isVisible = ref(false)
const showDetails = ref(false)

// The site's own cookie-free visitor statistics: on until the visitor objects. The app says
// whether the site counts views at all (see CookieConsent.vue).
const statsCounted = useState(STATS_COUNTED_STATE_KEY, () => false)
const stats = ref(true)

const consentCategories = ref({
  necessary: true,
  analytics: false,
  marketing: false,
})

// Geolocation state serialized from server SSR to client hydration
const isGdprZone = useState('is-gdpr-zone', () => {
  if (import.meta.server) {
    const event = useRequestEvent() as {
      headers?: { get?: (name: string) => string | null }
      node?: { req?: { headers?: Record<string, string | string[] | undefined> } }
    } | null
    if (event) {
      const h3Country = event.headers?.get?.('cf-ipcountry')
      const nodeHeaders = event.node?.req?.headers
      const country = (h3Country || nodeHeaders?.['cf-ipcountry'] || nodeHeaders?.['CF-IPCountry'] || '') as string
      return isGdprCountry(country)
    }
  }
  return true
})

function reopenFromHash(e: MouseEvent) {
  const link = (e.target as Element | null)?.closest?.('a[href]')
  if (!link || !link.getAttribute('href')?.endsWith('#cookie-settings')) return
  e.preventDefault()
  const existing = readConsentCookie()
  consentCategories.value = {
    necessary: true,
    analytics: existing?.analytics ?? false,
    marketing: existing?.marketing ?? false,
  }
  stats.value = !hasOptedOutOfStats()
  showDetails.value = Boolean(existing) || statsCounted.value
  isVisible.value = true
}

onMounted(() => {
  document.addEventListener('click', reopenFromHash)
  stats.value = !hasOptedOutOfStats()
  const consent = readConsentCookie()
  if (consent) {
    consentCategories.value = {
      necessary: true,
      analytics: consent.analytics,
      marketing: consent.marketing,
    }
    if (window.location.hash === '#cookie-settings') {
      showDetails.value = true
      isVisible.value = true
    }
    return // Already consented, keep hidden
  }

  if (isGpcEnabled()) {
    writeConsentCookie(false, false)
    return
  }

  // Check geolocation targeting before showing the banner
  if (props.targeting === 'everyone' || isGdprZone.value || window.location.hash === '#cookie-settings') {
    isVisible.value = true
  }
})

onUnmounted(() => {
  if (typeof document !== 'undefined') document.removeEventListener('click', reopenFromHash)
  useState(GDPR_BLOCK_STATE_KEY, () => false).value = false
})

function saveConsent(analytics: boolean, marketing: boolean) {
  const prev = readConsentCookie()
  writeConsentCookie(analytics, marketing)
  if (statsCounted.value) setStatsOptOut(!stats.value)
  consentCategories.value = { necessary: true, analytics, marketing }
  isVisible.value = false
  showDetails.value = false
  const revoked = Boolean((prev?.analytics && !analytics) || (prev?.marketing && !marketing))
  if (revoked) window.location.reload()
}

function accept() {
  stats.value = true
  saveConsent(true, true)
}

function decline() {
  saveConsent(false, false)
}

function savePreferences() {
  saveConsent(consentCategories.value.analytics, consentCategories.value.marketing)
}

const wrapperStyle = computed(() => {
  const p = props.padding
  return {
    backgroundColor: props.bgColor,
    color: props.textColor,
    padding: spacingToCss(p, '16px 24px'),
  }
})
</script>

<template>
  <div v-if="isVisible" class="canvas-gdpr fixed bottom-0 left-0 right-0 z-50 shadow-2xl transition-transform duration-500 ease-out translate-y-0" :style="wrapperStyle">
    <div class="max-w-7xl mx-auto flex flex-col items-center justify-between gap-4">
      <div class="w-full flex flex-col sm:flex-row items-center justify-between gap-4">
        <div class="text-sm flex-1 opacity-90 leading-relaxed text-center sm:text-left">
          {{ text }}
          <a v-if="policyLabel" :href="safeHref(policyUrl)" class="underline underline-offset-2 opacity-80 hover:opacity-100 transition-opacity ml-1 whitespace-nowrap">
            {{ policyLabel }}
          </a>
        </div>
        <div class="flex items-center gap-3 w-full sm:w-auto shrink-0 justify-center flex-wrap sm:flex-nowrap">
          <button
            v-if="declineLabel"
            class="px-4 py-2 text-xs font-semibold rounded-lg border border-white/25 hover:bg-white/10 transition-colors whitespace-nowrap"
            :style="{ color: textColor }"
            @click="decline"
          >
            {{ declineLabel }}
          </button>
          <button
            v-if="showPreferences"
            class="px-4 py-2 text-xs font-semibold rounded-lg border border-white/25 hover:bg-white/10 transition-colors whitespace-nowrap"
            :style="{ color: textColor }"
            @click="showDetails = !showDetails"
          >
            {{ preferencesLabel || 'Manage Preferences' }}
          </button>
          <button
            class="px-4 py-2 text-xs font-semibold rounded-lg border border-white/25 hover:bg-white/10 transition-colors whitespace-nowrap"
            :style="{ color: textColor }"
            @click="accept"
          >
            {{ acceptLabel }}
          </button>
        </div>
      </div>

      <!-- Preferences settings tray -->
      <div v-if="showDetails" class="w-full mt-4 pt-4 border-t border-white/10 flex flex-col gap-4 text-xs">
        <p class="opacity-80">Choose which cookies you allow us to set. Necessary cookies are always enabled.</p>
        <div class="flex flex-wrap gap-4 items-center">
          <label class="flex items-center gap-2 cursor-not-allowed opacity-80">
            <input type="checkbox" checked disabled class="accent-primary-500 rounded">
            <span>Necessary (Required)</span>
          </label>
          <label v-if="statsCounted" class="flex items-center gap-2 cursor-pointer hover:opacity-100 transition-opacity">
            <input v-model="stats" type="checkbox" class="accent-primary-500 rounded">
            <span>This site's own visit counts (no cookies)</span>
          </label>
          <label class="flex items-center gap-2 cursor-pointer hover:opacity-100 transition-opacity">
            <input v-model="consentCategories.analytics" type="checkbox" class="accent-primary-500 rounded">
            <span>Analytics & Statistics</span>
          </label>
          <label class="flex items-center gap-2 cursor-pointer hover:opacity-100 transition-opacity">
            <input v-model="consentCategories.marketing" type="checkbox" class="accent-primary-500 rounded">
            <span>Marketing & Retargeting</span>
          </label>
        </div>
        <div class="flex justify-end gap-2">
          <button
            class="px-3 py-1.5 rounded border border-white/20 hover:bg-white/10 transition-colors"
            @click="showDetails = false"
          >
            Cancel
          </button>
          <button
            class="px-4 py-1.5 font-bold rounded shadow hover:scale-105 transition-transform"
            :style="{ backgroundColor: accentOr(btnColor), color: btnColor ? '#030712' : THEME_ON_ACCENT }"
            @click="savePreferences"
          >
            Save Choices
          </button>
        </div>
      </div>
    </div>
  </div>
</template>

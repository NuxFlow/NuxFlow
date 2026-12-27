<script setup lang="ts">
import type { SiteSettingsResponse } from '#shared/lib/site-settings-types'
import { COOKIE_BANNER_KEY, COOKIE_BANNER_LIMITS, COOKIE_SETTINGS_HASH, DEFAULT_COOKIE_BANNER, parseCookieBannerSettings, type CookieBannerMode } from '#shared/lib/cookie-banner'

// Settings → Cookies: the cookie banner and the custom-code consent wait, one JSON setting
// (`privacy.cookie_banner`). Saved on its own — a PATCH /api/v1/settings carrying only that
// key, normalised by parseCookieBannerSettings() — never by the shared Settings save.

const { run, isRunning } = useAdminAction()
const { data, error, refresh } = await useFetch<SiteSettingsResponse>('/api/v1/settings')

const form = reactive({ ...DEFAULT_COOKIE_BANNER })
watch(() => data.value?.settings[COOKIE_BANNER_KEY], (v) => {
  if (data.value) Object.assign(form, parseCookieBannerSettings(v))
}, { immediate: true })

const hasCustomCode = computed(() => Boolean(data.value?.settings['appearance.custom_head_html'] || data.value?.settings['appearance.custom_body_html']))

const modeItems: { label: string; value: CookieBannerMode; description: string }[] = [
  { label: 'Automatic', value: 'auto', description: 'Shown to visitors in the UK, EU, EEA and Switzerland while your custom code is waiting for their consent. With no such code, nobody sees a banner.' },
  { label: 'Always', value: 'always', description: 'Shown to every visitor until they choose.' },
  { label: 'Off', value: 'off', description: 'Never shown — for a site using its own consent tool.' },
]

const offWithWait = computed(() => form.mode === 'off' && form.codeWaitsForConsent && hasCustomCode.value)

async function save() {
  await run(async () => {
    await $fetch<Record<string, unknown>>('/api/v1/settings', { method: 'PATCH', body: { settings: { [COOKIE_BANNER_KEY]: { ...form } } } })
    await refresh()
  }, { key: 'save', successTitle: 'Cookie settings saved', errorTitle: 'Couldn\'t save the cookie settings' })
}

function resetWording() {
  Object.assign(form, {
    message: DEFAULT_COOKIE_BANNER.message,
    acceptLabel: DEFAULT_COOKIE_BANNER.acceptLabel,
    rejectLabel: DEFAULT_COOKIE_BANNER.rejectLabel,
    chooseLabel: DEFAULT_COOKIE_BANNER.chooseLabel,
    policyLabel: DEFAULT_COOKIE_BANNER.policyLabel,
  })
}
</script>

<template>
  <div class="space-y-6">
    <p v-if="error" class="text-sm text-red-500">{{ getErrorMessage(error, 'Could not load the cookie settings') }}</p>

    <UCard>
      <template #header>
        <p class="text-sm font-semibold text-gray-900 dark:text-white">Cookie banner</p>
        <p class="mt-1 text-xs text-gray-500">
          NuxFlow's own visitor stats set no cookies, so a banner is only needed for code you add yourself (analytics, ad pixels, chat widgets).
          Visitors can still switch those stats off, or change their mind about cookies, with “Cookie settings” in the footer, or any link to <code>{{ COOKIE_SETTINGS_HASH }}</code>.
          View consent proof logs under <NuxtLink to="/admin/settings?tab=Privacy+%26+GDPR" class="text-primary-500 hover:underline">Privacy &amp; GDPR</NuxtLink>.
        </p>
      </template>
      <div class="space-y-5">
        <URadioGroup v-model="form.mode" :items="modeItems" />

        <label class="flex items-start gap-2 text-sm cursor-pointer text-gray-700 dark:text-gray-300">
          <input v-model="form.codeWaitsForConsent" type="checkbox" class="mt-0.5 rounded text-primary-500">
          <span>
            <span class="font-medium text-gray-900 dark:text-white">Wait for consent before loading custom code</span>
            <span class="block text-xs text-gray-500 dark:text-gray-400">
              For visitors in the UK, EU, EEA and Switzerland (or everyone when set to Always), custom code runs only after they accept optional cookies.
              Turn this off only if that code sets no optional cookies (fonts, verification tags) or brings its own consent tool.
            </span>
          </span>
        </label>

        <label class="flex items-start gap-2 text-sm cursor-pointer text-gray-700 dark:text-gray-300">
          <input v-model="form.respectGpc" type="checkbox" class="mt-0.5 rounded text-primary-500">
          <span>
            <span class="font-medium text-gray-900 dark:text-white">Respect Global Privacy Control (GPC) browser signals</span>
            <span class="block text-xs text-gray-500 dark:text-gray-400">
              Automatically opts visitors out of optional cookies when their browser sends <code>navigator.globalPrivacyControl</code>, without showing the banner.
            </span>
          </span>
        </label>

        <UAlert
          v-if="offWithWait"
          color="warning"
          variant="soft"
          icon="i-lucide-triangle-alert"
          description="With the banner off, visitors in the UK and EU can never accept, so your custom code won't run for them. Turn off the wait if your code handles consent itself."
        />
      </div>
    </UCard>

    <UCard v-if="form.mode !== 'off'">
      <template #header>
        <div class="flex items-center justify-between gap-2">
          <p class="text-sm font-semibold text-gray-900 dark:text-white">Wording</p>
          <UButton size="xs" variant="ghost" color="neutral" @click="resetWording">Reset wording</UButton>
        </div>
      </template>
      <div class="grid gap-4 sm:grid-cols-2">
        <UFormField label="Message" class="sm:col-span-2">
          <UTextarea v-model="form.message" :maxlength="COOKIE_BANNER_LIMITS.message" :rows="3" class="w-full" />
        </UFormField>
        <UFormField label="Accept button">
          <UInput v-model="form.acceptLabel" :maxlength="COOKIE_BANNER_LIMITS.label" class="w-full" />
        </UFormField>
        <UFormField label="Reject button">
          <UInput v-model="form.rejectLabel" :maxlength="COOKIE_BANNER_LIMITS.label" class="w-full" />
        </UFormField>
        <UFormField label="Choose button">
          <UInput v-model="form.chooseLabel" :maxlength="COOKIE_BANNER_LIMITS.label" class="w-full" />
        </UFormField>
        <UFormField label="Policy link text">
          <UInput v-model="form.policyLabel" :maxlength="COOKIE_BANNER_LIMITS.label" class="w-full" />
        </UFormField>
        <UFormField label="Policy page" hint="A page on this site, like /privacy, or an https link. Empty for no link." class="sm:col-span-2">
          <UInput v-model="form.policyUrl" :maxlength="COOKIE_BANNER_LIMITS.url" class="w-full" placeholder="/privacy" />
        </UFormField>
      </div>
    </UCard>

    <div class="flex justify-end">
      <UButton :loading="isRunning('save')" @click="save">Save cookie settings</UButton>
    </div>
  </div>
</template>

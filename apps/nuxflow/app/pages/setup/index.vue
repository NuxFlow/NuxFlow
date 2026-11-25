<script setup lang="ts">
import { browserTimeZone } from '#shared/lib/site-locale'

definePageMeta({ layout: 'auth' })

const route = useRoute()
const setupToken = typeof route.query.token === 'string' ? route.query.token : ''

const step = ref(1)
const totalSteps = 4

const form = reactive({
  site: { name: '', locale: 'en', timezone: 'UTC' },
  admin: { name: '', email: '', password: '' },
  template: 'landing',
})
// A catalog starter is installed from the dashboard once the new admin is signed in.
const starterFromCatalog = ref(false)

const { data: status } = await useFetch<{
  hasSite: boolean
  hasAdmin: boolean
  setupCompleted: boolean
  needsSetup: boolean
  requiresToken?: boolean
  site: { name: string; domain: string; locale: string; timezone: string } | null
  mediaStorage?: 'r2' | 'none'
}>('/api/v1/setup/status')
if (status.value?.site) {
  form.site.name = status.value.site.name || ''
  form.site.locale = status.value.site.locale || 'en'
  form.site.timezone = status.value.site.timezone || 'UTC'
} else {
  // A fresh install: start from the visitor's own timezone rather than UTC.
  onMounted(() => { form.site.timezone = browserTimeZone() })
}

const loading = ref(false)
const error = ref('')

const steps = [
  { id: 1, label: 'Site details', icon: 'i-lucide-globe' },
  { id: 2, label: 'Admin account', icon: 'i-lucide-user' },
  { id: 3, label: 'Starter site', icon: 'i-lucide-layout' },
  { id: 4, label: 'All done!', icon: 'i-lucide-check-circle' },
]

const signInEmail = useSignIn('email')
const { onSiteDomain } = useAccounts()
const needsSetup = useNeedsSetup()

function next() {
  if (step.value < totalSteps) step.value++
}

function back() {
  if (step.value > 1) step.value--
}

async function complete() {
  loading.value = true
  error.value = ''
  try {
    try {
      await $fetch('/api/v1/setup/complete', {
        method: 'POST',
        // No email step: the server picks Cloudflare Email when it's available (Settings → Email to change).
        body: { site: form.site, admin: form.admin, template: form.template, setupToken },
      })
      clearNuxtData('/api/v1/setup/status')
    } catch (e: unknown) {
      // 409: this site was already set up (perhaps by an earlier attempt whose answer got
      // lost). That isn't proof it was this person, so say so rather than "All done". A
      // setup that fails part way is undone on the server, so other errors can be retried.
      const fe = e as { status?: number; statusCode?: number; data?: { statusCode?: number } }
      const status = fe.status ?? fe.statusCode ?? fe.data?.statusCode
      if (status === 409) {
        error.value = 'This site has already been set up. Go to the admin and sign in to carry on.'
        return
      }
      throw e
    }
    // Clear stale setup-guard state so navigating to / doesn't loop back to /setup
    needsSetup.value = false
    // Auto sign-in is best-effort — if it fails the user lands on / and can sign in manually.
    // Under central sign-in there is nothing to sign in to on this domain: "Go to admin"
    // on the next step goes through the accounts origin like every other sign-in.
    if (!onSiteDomain) {
      try {
        await signInEmail.execute({ email: form.admin.email, password: form.admin.password })
      } catch { /* non-fatal */ }
    }
    step.value = totalSteps
  } catch (e: unknown) {
    error.value = getErrorMessage(e, 'Setup failed. Check the browser console for details.')
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="space-y-8">
    <!-- Logo + Title -->
    <div class="text-center">
      <div class="inline-flex items-center justify-center w-12 h-12 rounded-xl bg-primary-500 mb-4">
        <UIcon name="i-lucide-layers" class="w-6 h-6 text-white" />
      </div>
      <h1 class="text-2xl font-bold text-gray-900 dark:text-white">Welcome to NuxFlow</h1>
      <p class="mt-1 text-sm text-gray-500">Let's get your site ready in a few steps</p>
    </div>

    <!-- Step indicator -->
    <div class="flex items-center justify-center gap-2">
      <template v-for="s in steps" :key="s.id">
        <div
          class="flex items-center justify-center w-8 h-8 rounded-full text-xs font-medium transition-colors"
          :class="s.id < step
            ? 'bg-primary-500 text-[color:var(--nuxflow-on-primary,#0f172a)]'
            : s.id === step
              ? 'bg-primary-100 text-primary-700 dark:bg-primary-900 dark:text-primary-300 ring-2 ring-primary-500'
              : 'bg-gray-100 text-gray-400 dark:bg-gray-800'"
        >
          <UIcon v-if="s.id < step" name="i-lucide-check" class="w-4 h-4" />
          <span v-else>{{ s.id }}</span>
        </div>
        <div
          v-if="s.id < steps.length"
          class="w-8 h-px transition-colors"
          :class="s.id < step ? 'bg-primary-500' : 'bg-gray-200 dark:bg-gray-700'"
        />
      </template>
    </div>

    <!-- Missing setup token warning (shown immediately on step 1 for secondary sites) -->
    <UAlert
      v-if="status?.requiresToken && !setupToken && step < totalSteps"
      color="warning"
      variant="soft"
      icon="i-lucide-triangle-alert"
      title="Setup link token is missing"
      description="This site needs the full setup link (including ?token=...) provided when it was created. Without it, setup cannot be completed."
    />

    <!-- Step content -->
    <div class="glass rounded-2xl p-6">
      <SetupStepSite v-if="step === 1" v-model="form.site" @next="next" />
      <SetupStepAdmin v-else-if="step === 2" v-model="form.admin" :has-global-admin="status?.hasAdmin" @next="next" @back="back" />
      <SetupStepAppearance v-else-if="step === 3" v-model="form.template" v-model:from-catalog="starterFromCatalog" :loading="loading" :error="error" :media-storage="status?.mediaStorage" @next="complete" @back="back" />
      <SetupStepDone v-else-if="step === 4" :finish-in-admin="starterFromCatalog" />
    </div>
  </div>
</template>

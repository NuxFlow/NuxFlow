<script setup lang="ts">
import { renderSVG } from 'uqr'

// Two-step sign-in with an authenticator app (Better Auth's twoFactor plugin). Turning it
// on: confirm the password, scan the QR code (drawn here, from the otpauth link — the
// secret never goes to a third party), type one code to prove it works, then save the
// backup codes. After that, signing in with a password also asks for a code; passkeys and
// Google/GitHub sign-in already prove a second factor and skip it.

const client = useAuthClient()
const { user: sessionUser } = useUserSession()
const { run, isRunning } = useAdminAction()

const enabled = ref<boolean | null>(null)
const hasPassword = ref<boolean | null>(null)
const step = ref<'idle' | 'password' | 'scan' | 'codes'>('idle')
const intent = ref<'enable' | 'disable' | 'codes'>('enable')
const password = ref('')
const totpUri = ref('')
const code = ref('')
const backupCodes = ref<string[]>([])

async function loadState() {
  const [sessionRes, accountsRes] = await Promise.all([
    client.getSession(),
    client.listAccounts().catch(() => null),
  ])
  enabled.value = Boolean((sessionRes.data?.user as { twoFactorEnabled?: boolean } | undefined)?.twoFactorEnabled)
  // Default to true if listAccounts fails so transient errors don't hide 2FA controls.
  hasPassword.value = accountsRes?.data ? accountsRes.data.some(a => a.providerId === 'credential') : true
}
onMounted(loadState)

const qrSvg = computed(() => (totpUri.value ? renderSVG(totpUri.value, { border: 1 }) : ''))
const manualKey = computed(() => {
  try {
    return new URL(totpUri.value).searchParams.get('secret') ?? ''
  }
  catch {
    return ''
  }
})

function start(what: 'enable' | 'disable' | 'codes') {
  intent.value = what
  password.value = ''
  code.value = ''
  step.value = 'password'
}

function cancel() {
  step.value = 'idle'
  password.value = ''
  code.value = ''
  totpUri.value = ''
}

async function confirmPassword() {
  if (intent.value === 'enable') {
    await run(async () => {
      const res = await client.twoFactor.enable({ password: password.value })
      throwIfAuthError(res)
      const data = res.data
      if (!data || data.method !== 'totp') throw new Error('The authenticator app setup didn\'t start. Try again.')
      totpUri.value = data.totpURI
      backupCodes.value = data.backupCodes
      step.value = 'scan'
    }, { key: 'step', errorTitle: "Couldn't start two-step sign-in" })
  }
  else if (intent.value === 'disable') {
    await run(async () => {
      throwIfAuthError(await client.twoFactor.disable({ password: password.value }))
      enabled.value = false
      cancel()
    }, { key: 'step', successTitle: 'Two-step sign-in turned off', errorTitle: "Couldn't turn two-step sign-in off" })
  }
  else {
    await run(async () => {
      const res = await client.twoFactor.generateBackupCodes({ password: password.value })
      throwIfAuthError(res)
      backupCodes.value = res.data?.backupCodes ?? []
      step.value = 'codes'
    }, { key: 'step', successTitle: 'New backup codes made — the old ones no longer work', errorTitle: "Couldn't make new backup codes" })
  }
}

async function confirmCode() {
  await run(async () => {
    throwIfAuthError(await client.twoFactor.verifyTotp({ code: code.value.replace(/\s+/g, '') }))
    enabled.value = true
    step.value = 'codes'
  }, { key: 'step', successTitle: 'Two-step sign-in is on', errorTitle: "That code didn't work" })
}

function downloadCodes() {
  const text = `Backup codes for two-step sign-in (${window.location.host})\nEach works once.\n\n${backupCodes.value.join('\n')}\n`
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }))
  const a = Object.assign(document.createElement('a'), { href: url, download: 'backup-codes.txt' })
  a.click()
  URL.revokeObjectURL(url)
}
</script>

<template>
  <UCard data-testid="two-factor-card">
    <template #header>
      <div class="flex items-center justify-between gap-2">
        <div>
          <p class="text-sm font-semibold text-gray-900 dark:text-white">
            Two-step sign-in
            <UBadge v-if="enabled" label="On" size="xs" color="success" variant="soft" class="ml-1" />
          </p>
          <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">After your password, also ask for a code from an authenticator app (Google Authenticator, 1Password, Authy…).</p>
        </div>
        <template v-if="step === 'idle' && enabled !== null">
          <UButton v-if="!enabled && hasPassword !== false" size="xs" @click="start('enable')">Turn on</UButton>
          <div v-else-if="enabled" class="flex gap-2">
            <UButton size="xs" variant="soft" @click="start('codes')">New backup codes</UButton>
            <UButton size="xs" variant="soft" color="error" @click="start('disable')">Turn off</UButton>
          </div>
        </template>
      </div>
    </template>

    <form v-if="step === 'password'" class="flex flex-wrap items-end gap-3" @submit.prevent="confirmPassword">
      <UFormField label="Your password" class="flex-1 min-w-56">
        <UInput v-model="password" type="password" autocomplete="current-password" class="w-full" autofocus />
      </UFormField>
      <UButton type="submit" :disabled="!password" :loading="isRunning('step')">Continue</UButton>
      <UButton variant="ghost" color="neutral" @click="cancel">Cancel</UButton>
    </form>

    <div v-else-if="step === 'scan'" class="space-y-4">
      <p class="text-sm text-gray-600 dark:text-gray-300">Scan this with your authenticator app, then type the 6-digit code it shows.</p>
      <div class="flex flex-wrap items-start gap-4">
        <!-- Generated here from the otpauth link: plain SVG, nothing from outside. -->
        <!-- eslint-disable-next-line vue/no-v-html -->
        <div class="w-44 h-44 bg-white p-2 rounded-lg" v-html="qrSvg" />
        <div class="text-xs text-gray-500 space-y-1 min-w-0">
          <p>Can't scan it? Enter this key instead:</p>
          <code class="block break-all text-sm text-gray-900 dark:text-white">{{ manualKey }}</code>
        </div>
      </div>
      <form class="flex flex-wrap items-end gap-3" @submit.prevent="confirmCode">
        <UFormField label="Code from the app">
          <UInput v-model="code" inputmode="numeric" autocomplete="one-time-code" maxlength="8" class="w-40" />
        </UFormField>
        <UButton type="submit" :disabled="!code.trim()" :loading="isRunning('step')">Turn on</UButton>
        <UButton variant="ghost" color="neutral" @click="cancel">Cancel</UButton>
      </form>
    </div>

    <div v-else-if="step === 'codes'" class="space-y-3">
      <UAlert
        icon="i-lucide-key-round"
        color="warning"
        variant="soft"
        title="Save these backup codes now"
        description="If you lose your phone, each code lets you sign in once. They won't be shown again."
      />
      <ul class="grid grid-cols-2 sm:grid-cols-3 gap-2 font-mono text-sm">
        <li v-for="c in backupCodes" :key="c" class="px-2 py-1 rounded bg-gray-50 dark:bg-gray-800 text-gray-900 dark:text-white">{{ c }}</li>
      </ul>
      <div class="flex gap-2">
        <UButton size="sm" variant="soft" icon="i-lucide-download" @click="downloadCodes">Download</UButton>
        <UButton size="sm" @click="cancel">I've saved them</UButton>
      </div>
    </div>

    <p v-else-if="enabled" class="text-sm text-gray-500 dark:text-gray-400">Signing in with your password asks for a code. Keep your backup codes somewhere safe.</p>
    <div v-else-if="enabled === false && hasPassword === false" class="flex flex-wrap items-center justify-between gap-3">
      <p class="text-sm text-gray-500 dark:text-gray-400">
        You sign in without a password (using Google, GitHub, or a passkey), which already protects your account. Set a password first if you also want to use an authenticator app.
      </p>
      <UButton size="xs" variant="soft" :to="`/forgot-password?email=${encodeURIComponent(sessionUser?.email ?? '')}`">Set a password</UButton>
    </div>
    <p v-else-if="enabled === false" class="text-sm text-gray-500 dark:text-gray-400">Off. Turning it on protects your account even if someone learns your password.</p>
  </UCard>
</template>

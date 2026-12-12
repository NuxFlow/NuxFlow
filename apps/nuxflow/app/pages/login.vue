<script setup lang="ts">
import { z } from 'zod'

definePageMeta({ layout: 'auth' })

const route = useRoute()
const { providers: socialProviders, has: hasProvider } = await useSocialProviders()
const { isAccountsHost, onSiteDomain, signInUrl } = useAccounts()

// Under central sign-in a site's own domain never shows a password field — where that
// site's admins can add their own scripts. (The server already redirects /login there;
// this covers arriving by client-side navigation.)
if (onSiteDomain) {
  await navigateTo(signInUrl(typeof route.query.redirect === 'string' ? route.query.redirect : '/admin'), { external: true })
}

const { siteId, site } = await useAccountsSite()
useAuthPageTitle('Sign in', computed(() => site.value?.name))

// Where to go once signed in. On the accounts origin that's `next` (e.g. back into the
// /authorize handoff for a site) or the account page; on a single-site install, the
// `redirect` it was sent here with.
const destination = computed(() => isAccountsHost
  ? safeNextPath(route.query.next, siteId.value ? `/authorize?${new URLSearchParams({ site: siteId.value })}` : '/account')
  : safeNextPath(route.query.redirect, '/admin'))

// "Confirm it's you" (useAccounts().reauthUrl()): an already signed-in person signing in
// again so the session counts as fresh for a passkey or sign-in-method change.
const { loggedIn, user } = useUserSession()
const reauth = computed(() => route.query.reauth === '1' && loggedIn.value)

// Sent here by a "confirm your email" link (server/utils/verify-email-gate.ts): '1' = not
// signed in, 'other' = signed in as a different account than the one the link is for.
const confirmEmail = computed(() => route.query.confirmEmail === '1' || route.query.confirmEmail === 'other' ? route.query.confirmEmail : null)

// Already signed in on the accounts origin — nothing to do here.
if (isAccountsHost && loggedIn.value && !reauth.value && confirmEmail.value !== 'other') {
  await navigateTo(destination.value)
}

const signInEmail = useSignIn('email')
const signInPasskey = useSignIn('passkey')
const signInSocialAction = useSignIn('social')

const schema = z.object({
  email: z.string().email('Enter a valid email address'),
  password: z.string().min(1, 'Password is required'),
})

const {
  siteKey: captchaSiteKey,
  token: captchaToken,
  widget: captchaWidget,
  ready: captchaReady,
  fetchOptions: captchaFetchOptions,
  reset: resetCaptcha,
} = await useSignInCaptcha()

const form = reactive({ email: reauth.value ? (user.value?.email ?? '') : '', password: '', rememberMe: true })
const loading = ref(false)
const error = ref('')
const verified = ref(false)

const SOCIAL_ERROR_MESSAGES: Record<string, string> = {
  'account_not_linked': 'This Google/GitHub account isn\'t linked to any NuxFlow account. Sign in with your email and password first, then connect your social account from your account page.',
  'account-already-linked': 'That social account is already connected to a different user.',
  'provider-not-found': 'This sign-in provider is not enabled.',
}

onMounted(() => {
  const queryError = route.query.error as string | undefined
  if (queryError) {
    error.value = SOCIAL_ERROR_MESSAGES[queryError] ?? `Sign-in error: ${queryError}`
  }
  if (route.query.verified === '1') {
    verified.value = true
  }
})

function carry(path: string): string {
  const params = new URLSearchParams()
  if (siteId.value) params.set('site', siteId.value)
  if (isAccountsHost && typeof route.query.next === 'string') params.set('next', route.query.next)
  if (!isAccountsHost && typeof route.query.redirect === 'string') params.set('redirect', route.query.redirect)
  const qs = params.toString()
  return qs ? `${path}?${qs}` : path
}

// Tells the server which site this sign-in is for, so the "new sign-in" alert can name it
// (it's sent as the platform's own site under central sign-in). Wording only — see
// signInDestination() in server/utils/security-alerts.ts.
function signInFetchOptions(extra?: { headers: Record<string, string> }) {
  const headers: Record<string, string> = { ...extra?.headers }
  if (siteId.value) headers['x-nuxflow-signin-site'] = siteId.value
  return Object.keys(headers).length ? { headers } : undefined
}

async function submit() {
  loading.value = true
  error.value = ''
  try {
    await signInEmail.execute({
      email: form.email,
      password: form.password,
      rememberMe: form.rememberMe,
      fetchOptions: signInFetchOptions(captchaFetchOptions()),
    })
    if (signInEmail.error.value) {
      error.value = signInEmail.error.value.message ?? 'Invalid email or password'
      return
    }
    // Right password, and the account has two-step sign-in: ask for the code next.
    if (signInEmail.needsTwoFactor.value) {
      twoFactorStep.value = true
      return
    }
    window.location.href = destination.value
  } catch {
    error.value = 'Invalid email or password'
  } finally {
    loading.value = false
    // The token is single-use, whether or not the attempt succeeded.
    if (captchaSiteKey.value) resetCaptcha()
  }
}

// ── Two-step sign-in ─────────────────────────────────────────────────────────
// The code from the authenticator app, or one of the backup codes. Better Auth holds the
// half-finished sign-in in a short-lived cookie until one of them is checked.
const twoFactorStep = ref(false)
const useBackupCode = ref(false)
const twoFactorCode = ref('')
const trustDevice = ref(false)

async function verifyTwoFactor() {
  loading.value = true
  error.value = ''
  try {
    const code = twoFactorCode.value.replace(/\s+/g, '')
    const client = useAuthClient()
    const fetchOptions = signInFetchOptions()
    const res = useBackupCode.value
      ? await client.twoFactor.verifyBackupCode({ code, trustDevice: trustDevice.value, fetchOptions })
      : await client.twoFactor.verifyTotp({ code, trustDevice: trustDevice.value, fetchOptions })
    if (res.error) {
      error.value = res.error.message ?? 'That code didn\'t work'
      return
    }
    window.location.href = destination.value
  }
  catch {
    error.value = 'That code didn\'t work'
  }
  finally {
    loading.value = false
  }
}

async function signInWithPasskey() {
  loading.value = true
  error.value = ''
  try {
    await signInPasskey.execute({ fetchOptions: signInFetchOptions() })
    if (signInPasskey.error.value) {
      error.value = signInPasskey.error.value.message ?? 'Biometric authentication failed'
      return
    }
    window.location.href = destination.value
  } catch {
    error.value = 'Biometric authentication failed or cancelled'
  } finally {
    loading.value = false
  }
}

async function signInSocial(provider: 'google' | 'github') {
  await signInSocialAction.execute({ provider, callbackURL: destination.value })
}
</script>

<template>
  <div class="space-y-6">
    <AccountsSiteBrand
      v-if="reauth"
      :site="null"
      heading="Confirm it's you"
      subheading="Sign in again to change your passkeys or sign-in methods. You'll stay signed in to your sites."
    />
    <AccountsSiteBrand
      v-else
      :site="site"
      :heading="site ? `Sign in to ${site.name}` : 'Sign in to NuxFlow'"
      :subheading="isAccountsHost ? 'One account for every NuxFlow site — you only ever enter your password here.' : 'Welcome back — enter your details below'"
    />

    <form v-if="twoFactorStep" class="glass rounded-2xl p-6 space-y-4" @submit.prevent="verifyTwoFactor">
      <p class="text-sm text-gray-600 dark:text-gray-300">
        {{ useBackupCode ? 'Enter one of the backup codes you saved when you turned on two-step sign-in. Each works once.' : 'Enter the 6-digit code from your authenticator app.' }}
      </p>
      <UFormField :label="useBackupCode ? 'Backup code' : 'Code'">
        <UInput
          v-model="twoFactorCode"
          :inputmode="useBackupCode ? 'text' : 'numeric'"
          autocomplete="one-time-code"
          :maxlength="useBackupCode ? 40 : 8"
          class="w-full"
          autofocus
        />
      </UFormField>
      <UCheckbox v-model="trustDevice" label="Don't ask again on this device for 30 days" />
      <UAlert v-if="error" color="error" variant="soft" :description="error" />
      <UButton type="submit" block :loading="loading" :disabled="!twoFactorCode.trim()">Continue</UButton>
      <button type="button" class="w-full text-center text-xs text-primary-500 hover:underline" @click="useBackupCode = !useBackupCode; twoFactorCode = ''; error = ''">
        {{ useBackupCode ? 'Use the authenticator app instead' : 'Lost your phone? Use a backup code' }}
      </button>
    </form>

    <UForm v-else :schema="schema" :state="form" class="glass rounded-2xl p-6 space-y-4" @submit="submit">
      <UFormField name="email" label="Email address">
        <UInput v-model="form.email" type="email" placeholder="you@example.com" autocomplete="email" class="w-full" />
      </UFormField>

      <UFormField name="password" label="Password">
        <UInput v-model="form.password" type="password" placeholder="••••••••" autocomplete="current-password" class="w-full" />
      </UFormField>

      <div class="flex items-center justify-between">
        <UCheckbox v-model="form.rememberMe" label="Keep me signed in" />
        <NuxtLink :to="carry('/forgot-password')" class="text-xs text-primary-500 hover:underline">Forgot password?</NuxtLink>
      </div>

      <UAlert v-if="verified" color="success" variant="soft" description="Email verified — you can sign in now." />
      <UAlert
        v-if="confirmEmail"
        color="info"
        variant="soft"
        icon="i-lucide-mail-check"
        :title="confirmEmail === 'other' ? 'That link is for a different account' : 'Sign in to confirm your email address'"
        description="Sign in with the account the email was sent about, and the address is confirmed straight away. If you never made an account with this address, you can ignore the email, or use Forgot password to make the account yours."
      />
      <UAlert v-if="error" color="error" variant="soft" :description="error" />

      <NuxtTurnstile v-if="captchaSiteKey" ref="captchaWidget" v-model="captchaToken" :site-key="captchaSiteKey" />

      <div class="flex flex-col gap-2">
        <UButton type="submit" block :loading="loading" :disabled="!captchaReady">Sign in</UButton>
        <UButton
          type="button"
          block
          variant="subtle"
          icon="i-lucide-fingerprint"
          :loading="loading"
          @click="signInWithPasskey"
        >
          Sign in with Passkey
        </UButton>
      </div>

      <template v-if="socialProviders.length">
      <div class="relative flex items-center gap-3">
        <div class="flex-1 h-px bg-gray-200 dark:bg-gray-700" />
        <span class="text-xs text-gray-400">or</span>
        <div class="flex-1 h-px bg-gray-200 dark:bg-gray-700" />
      </div>

      <div class="grid gap-3" :class="socialProviders.length > 1 ? 'grid-cols-2' : 'grid-cols-1'">
        <UButton v-if="hasProvider('google')" variant="outline" block @click="signInSocial('google')">
          <UIcon name="i-simple-icons-google" class="w-4 h-4 mr-2" />
          Google
        </UButton>
        <UButton v-if="hasProvider('github')" variant="outline" block @click="signInSocial('github')">
          <UIcon name="i-simple-icons-github" class="w-4 h-4 mr-2" />
          GitHub
        </UButton>
      </div>
      </template>

      <!-- Registration is per site (a site's own "public registration" setting), so on the
           accounts origin it's only offered when signing in to a particular site. -->
      <p v-if="!reauth && (!isAccountsHost || site?.allowRegistration)" class="text-center text-sm text-gray-500 dark:text-gray-400">
        Don't have an account?
        <NuxtLink :to="carry('/register')" class="text-primary-600 dark:text-primary-400 hover:underline font-medium">Sign up</NuxtLink>
      </p>
    </UForm>
  </div>
</template>

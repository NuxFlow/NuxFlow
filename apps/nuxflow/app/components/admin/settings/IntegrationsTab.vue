<script setup lang="ts">
import type { IntegrationsState, SocialState } from '~/types/admin-settings'

const integrations = defineModel<IntegrationsState>('integrations', { required: true })
const social = defineModel<SocialState>('social', { required: true })
const props = defineProps<{
  domain: string
  /** Social login is one OAuth app for the whole deployment, configured on the primary site. */
  isPrimary: boolean
  /** The hosting platform's Turnstile covers this site (`active`), or would but for its own domain. */
  hostTurnstile: 'active' | 'own-domain' | null
  saving: boolean
  onSave: () => Promise<void>
}>()

// OAuth callbacks land on the accounts origin under central sign-in; otherwise on this site.
const { accountsOrigin } = useAccounts()
const callbackOrigin = computed(() => accountsOrigin ?? `https://${props.domain || 'yourdomain.com'}`)
// Step-by-step: a free Cloudflare account and widget for a site on its own domain.
const OWN_DOMAIN_GUIDE = 'https://github.com/NuxFlow/NuxFlow/blob/main/docs/user-guide.md#turning-it-on-for-your-own-domain'
// Where the sign-in form (and so the Turnstile widget) is shown.
const signInHost = computed(() => new URL(callbackOrigin.value).hostname)
</script>

<template>
  <UCard>
    <template #header><p class="text-sm font-semibold text-gray-900 dark:text-white">Cloudflare Turnstile</p></template>
    <div class="space-y-4">
      <UAlert
        v-if="hostTurnstile === 'active'"
        color="success"
        variant="soft"
        icon="i-lucide-shield-check"
        description="Your hosting already protects your forms from bots. You don't need to do anything here. Only add your own keys if you have your own Cloudflare Turnstile widget."
      />
      <UAlert
        v-else-if="hostTurnstile === 'own-domain'"
        color="neutral"
        variant="soft"
        icon="i-lucide-info"
        :actions="[{ label: 'How to set it up', to: OWN_DOMAIN_GUIDE, target: '_blank', variant: 'link', trailingIcon: 'i-lucide-external-link' }]"
        description="Your hosting's bot check doesn't cover your own domain. Your forms are still protected by a hidden spam trap and a rate limit. To add Turnstile too, create a free widget in your own Cloudflare account and paste both keys below."
      />
      <UFormField label="Site key" hint="Public key shown to visitors">
        <UInput v-model="integrations.turnstileSiteKey" placeholder="0x4AAA…" />
      </UFormField>
      <UFormField label="Secret key" hint="Kept encrypted, never shown again">
        <UInput v-model="integrations.turnstileSecretKey" type="password" autocomplete="off" placeholder="0x4AAA…" />
      </UFormField>
      <p class="text-xs text-gray-400">
        Both keys come from the same widget (Cloudflare dashboard → Turnstile). Forms are checked only when both are set. Add {{ domain || 'this site\'s domain' }} to the widget's hostnames.
      </p>
      <div v-if="isPrimary" class="space-y-2 border-t border-gray-100 dark:border-gray-800 pt-4">
        <USwitch
          v-model="social.turnstileSignIn"
          label="Also check sign-in, password-reset and new-account requests"
          description="Stops bots before they reach the password check, for every site on this installation. Passkey and Google/GitHub sign-in are not affected."
        />
        <UAlert
          v-if="social.turnstileSignIn"
          color="warning"
          variant="soft"
          icon="i-lucide-triangle-alert"
          :description="`Before saving, add ${signInHost} to this widget's hostnames in the Cloudflare dashboard (Turnstile → your widget → Hostname management). If it's missing, nobody can sign in with a password. Passkeys still work, and removing the secret key turns the check off.`"
        />
      </div>
    </div>
    <template #footer>
      <div class="flex justify-end">
        <UButton :loading="saving" @click="onSave">Save changes</UButton>
      </div>
    </template>
  </UCard>

  <UCard v-if="isPrimary" class="mt-6">
    <template #header><p class="text-sm font-semibold text-gray-900 dark:text-white">Social Login</p></template>
    <div class="space-y-6">
      <p class="text-sm text-gray-500 dark:text-gray-400">
        "Sign in with Google/GitHub" for every site on this installation — accounts are shared, so there's one OAuth app for all of them, set here on the main site. Leave blank to use the environment-variable default (if one is configured).
      </p>

      <div class="space-y-3">
        <p class="text-sm font-medium text-gray-900 dark:text-white flex items-center gap-2">
          <UIcon name="i-simple-icons-google" class="w-4 h-4" /> Google
        </p>
        <UFormField label="Client ID">
          <UInput v-model="social.googleClientId" placeholder="xxxxx.apps.googleusercontent.com" />
        </UFormField>
        <UFormField label="Client secret">
          <UInput v-model="social.googleClientSecret" type="password" placeholder="GOCSPX-…" />
        </UFormField>
        <p class="text-xs text-gray-400">
          Authorized redirect URI: <code class="bg-gray-100 dark:bg-gray-800 px-1 rounded">{{ callbackOrigin }}/api/auth/callback/google</code>
        </p>
      </div>

      <div class="space-y-3 border-t border-gray-100 dark:border-gray-800 pt-6">
        <p class="text-sm font-medium text-gray-900 dark:text-white flex items-center gap-2">
          <UIcon name="i-simple-icons-github" class="w-4 h-4" /> GitHub
        </p>
        <UFormField label="Client ID">
          <UInput v-model="social.githubClientId" placeholder="Iv1.xxxxxxxxxxxx" />
        </UFormField>
        <UFormField label="Client secret">
          <UInput v-model="social.githubClientSecret" type="password" placeholder="••••••••" />
        </UFormField>
        <p class="text-xs text-gray-400">
          Authorization callback URL: <code class="bg-gray-100 dark:bg-gray-800 px-1 rounded">{{ callbackOrigin }}/api/auth/callback/github</code>.
        </p>
      </div>
    </div>
    <template #footer>
      <div class="flex items-center justify-between">
        <p class="text-xs text-gray-400">Client secrets are encrypted at rest using AES-GCM.</p>
        <UButton :loading="saving" @click="onSave">Save changes</UButton>
      </div>
    </template>
  </UCard>
</template>

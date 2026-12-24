<script setup lang="ts">
import { OAUTH_SCOPE_LABELS, type OAuthConsentInfo, type OAuthScope } from '#shared/lib/oauth'

// The Allow page for an AI app connecting to a site (server/utils/oauth/flow.ts, step 2).
// On the accounts domain under central sign-in (the site's own scripts never run here),
// on the site itself in same-origin mode. The person sees the app, the site, and what it
// asks for, and may untick anything before allowing.
definePageMeta({ layout: 'auth' })
useAuthPageTitle('Connect an app')

const route = useRoute()
const { central, isAccountsHost, signInUrl } = useAccounts()
// On a site's own domain under central sign-in the Allow page lives on the accounts domain.
if (central && !isAccountsHost) throw createError({ statusCode: 404, statusMessage: 'Not found' })

const requestId = typeof route.query.request === 'string' ? route.query.request : ''
const siteId = typeof route.query.site === 'string' ? route.query.site : ''

const { data, error: loadError } = await useFetch<OAuthConsentInfo>('/_nuxflow/oauth/consent', {
  query: { request: requestId, ...(siteId ? { site: siteId } : {}) },
  headers: useRequestHeaders(['cookie']),
})

function loginUrl(): string {
  if (isAccountsHost) return `/login?${new URLSearchParams({ ...(siteId ? { site: siteId } : {}), next: route.fullPath })}`
  return signInUrl(route.fullPath)
}

if (loadError.value?.statusCode === 401) await navigateTo(loginUrl())

const ticked = ref<OAuthScope[]>([])
watchEffect(() => {
  if (!data.value || ticked.value.length) return
  ticked.value = [...data.value.allowedScopes]
})

const busy = ref<'allow' | 'deny' | null>(null)
const error = ref('')

async function answer(allow: boolean) {
  busy.value = allow ? 'allow' : 'deny'
  error.value = ''
  try {
    const { redirect } = await $fetch<{ redirect: string }>('/_nuxflow/oauth/consent', {
      method: 'POST',
      body: { request: requestId, ...(siteId ? { site: siteId } : {}), allow, scopes: ticked.value },
    })
    window.location.href = redirect
  } catch (e: unknown) {
    error.value = getErrorMessage(e, 'Could not finish connecting the app. Please try again from the app.')
    busy.value = null
  }
}

const { signOut } = useUserSession()
async function useAnotherAccount() {
  await signOut()
  await navigateTo(loginUrl())
}

const sensitive: OAuthScope[] = ['read:personal', 'manage:settings']
</script>

<template>
  <div class="space-y-6">
    <div v-if="loadError && loadError.statusCode !== 401" class="glass rounded-2xl p-6 text-center space-y-3" data-testid="authorize-app-error">
      <UIcon name="i-lucide-circle-x" class="w-10 h-10 text-red-400 mx-auto" />
      <p class="font-semibold text-gray-900 dark:text-white">Couldn't connect the app</p>
      <p class="text-sm text-gray-500">{{ getErrorMessage(loadError, 'This request has expired or was already answered. Start again from the app.') }}</p>
    </div>

    <template v-else-if="data">
      <AccountsSiteBrand
        :site="data.site"
        :heading="`Connect ${data.client.name} to ${data.site.name}?`"
        :subheading="data.site.domain"
      />

      <div class="glass rounded-2xl p-6 space-y-5">
        <div class="flex items-center gap-3">
          <UAvatar :src="data.user.image ?? undefined" :alt="data.user.name" size="md" />
          <div class="min-w-0">
            <p class="text-sm font-medium text-gray-900 dark:text-white truncate">{{ data.user.name }}</p>
            <p class="text-xs text-gray-500 truncate">{{ data.user.email }}</p>
          </div>
        </div>

        <UAlert v-if="data.refusal" color="warning" variant="soft" icon="i-lucide-triangle-alert" :description="data.refusal" />

        <template v-else>
          <p class="text-sm text-gray-600 dark:text-gray-400">
            <strong class="text-gray-900 dark:text-white">{{ data.client.name }}</strong>
            <span class="text-gray-500"> ({{ data.client.host }})</span>
            wants to work on {{ data.site.name }} as you. It can only do what your role allows, and you can disconnect it at any time in Settings → API keys.
          </p>

          <UAlert
            v-if="data.client.redirectLooksForeign"
            color="warning"
            variant="soft"
            icon="i-lucide-triangle-alert"
            :description="`After you allow it, you'll be sent to ${data.client.redirectHost}, which isn't ${data.client.host}. Only continue if you trust it.`"
          />

          <fieldset class="space-y-3">
            <legend class="text-sm font-medium text-gray-900 dark:text-white mb-2">It may:</legend>
            <UCheckbox
              v-for="scope in data.scopes"
              :key="scope"
              v-model="ticked"
              :value="scope"
              :disabled="!data.allowedScopes.includes(scope)"
              :label="OAUTH_SCOPE_LABELS[scope]"
              :description="!data.allowedScopes.includes(scope) ? 'Your role here doesn\'t allow this.' : sensitive.includes(scope) ? 'Only allow this if you need the app to.' : undefined"
              :data-testid="`scope-${scope}`"
            />
          </fieldset>
        </template>

        <UAlert v-if="error" color="error" variant="soft" :description="error" />

        <div class="flex flex-col gap-2">
          <UButton v-if="!data.refusal" block :loading="busy === 'allow'" :disabled="!!busy || !ticked.length" data-testid="authorize-app-allow" @click="answer(true)">
            Allow
          </UButton>
          <UButton block variant="soft" color="neutral" :loading="busy === 'deny'" :disabled="!!busy" data-testid="authorize-app-deny" @click="answer(false)">
            {{ data.refusal ? 'Go back to the app' : 'Deny' }}
          </UButton>
          <UButton block variant="ghost" color="neutral" :disabled="!!busy" @click="useAnotherAccount">
            Use a different account
          </UButton>
        </div>
      </div>
    </template>
  </div>
</template>

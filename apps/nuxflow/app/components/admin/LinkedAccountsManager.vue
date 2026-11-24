<script setup lang="ts">
const { user: sessionUser } = useUserSession()
const { isAccountsHost } = useAccounts()
const client = useAuthClient()
const { run, isRunning, toast } = useAdminAction()
const route = useRoute()

// Better Auth's own shape for a linked sign-in method, not a copy of it.
type LinkedAccount = NonNullable<Awaited<ReturnType<typeof client.listAccounts>>['data']>[number]

const ALL_PROVIDERS = [
  { id: 'google', label: 'Google', icon: 'i-simple-icons-google' },
  { id: 'github', label: 'GitHub', icon: 'i-simple-icons-github' },
] as const
// Only providers the operator has set up; a linked one stays listed so it can be removed.
const { has: providerEnabled } = await useSocialProviders()
const PROVIDERS = computed(() => ALL_PROVIDERS.filter(p => providerEnabled(p.id) || accounts.value.some(a => a.providerId === p.id)))

const accounts = ref<LinkedAccount[]>([])
const loading = ref(true)
const loadFailed = ref(false)
// Better Auth refused the last disconnect because the sign-in is over a day old.
const needsReauth = ref(false)
// Not isRunning(): stays set on success, because the browser is about to leave for OAuth.
const linking = ref<string | null>(null)

const linkedProviderIds = computed(() => new Set(accounts.value.map(a => a.providerId)))
const hasPasswordAccount = computed(() => linkedProviderIds.value.has('credential'))

async function fetchAccounts() {
  loading.value = true
  loadFailed.value = false
  const list = await run(async () => {
    const res = await client.listAccounts()
    throwIfAuthError(res)
    return res?.data ?? []
  }, { errorTitle: "Couldn't load linked accounts", key: 'load' })
  accounts.value = list ?? []
  loadFailed.value = !list
  loading.value = false
}

async function linkProvider(providerId: string) {
  linking.value = providerId
  const started = await run(async () => {
    throwIfAuthError(await client.linkSocial({
      provider: providerId,
      // Back to the page this panel is on (/account, or the admin Security tab for an admin).
      callbackURL: `${window.location.origin}${isAccountsHost ? '/account' : route.fullPath}`,
    }))
    return true
  }, { errorTitle: "Couldn't connect provider" })
  if (!started) linking.value = null
}

async function unlinkProvider(providerId: string) {
  // Never allow removing the last auth method
  const remaining = accounts.value.filter(a => a.providerId !== providerId)
  if (remaining.length === 0) {
    toast.add({
      title: 'Cannot disconnect your only login method',
      description: 'Set a password or connect another provider first.',
      color: 'error',
    })
    return
  }

  // unlinkAccount identifies the linked-account row by its own accountId, not
  // by providerId — passing providerId here was a pre-existing bug, only
  // surfaced now that the client is properly typed instead of cast to `any`.
  const account = accounts.value.find(a => a.providerId === providerId)
  if (!account) return

  needsReauth.value = false
  await run(async () => {
    const res = await client.unlinkAccount({ accountId: account.accountId })
    if (isSessionNotFresh(res)) {
      needsReauth.value = true
      return false
    }
    throwIfAuthError(res)
    await fetchAccounts()
    return true
  }, { successTitle: done => (done ? 'Provider disconnected' : undefined), errorTitle: "Couldn't disconnect provider", key: `unlink:${providerId}` })
}

// Show a toast if Better Auth redirected back with a linking error
onMounted(async () => {
  const error = route.query.error as string | undefined
  if (error) {
    const messages: Record<string, string> = {
      'account-already-linked': 'That provider account is already linked to another user.',
      'provider-not-found': 'Provider not found or not enabled.',
    }
    toast.add({ title: messages[error] ?? `Could not connect provider: ${error}`, color: 'error' })
  }
  await fetchAccounts()
})
</script>

<template>
  <UCard>
    <template #header>
      <div class="flex items-center justify-between">
        <div>
          <p class="text-sm font-semibold text-gray-900 dark:text-white">Connected Social Accounts</p>
          <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
            Link a social provider to sign in without a password.
          </p>
        </div>
        <UIcon name="i-lucide-link" class="w-6 h-6 text-primary-500" />
      </div>
    </template>

    <div class="space-y-4">
      <div v-if="loading" class="flex items-center justify-center py-6 space-x-2">
        <UIcon name="i-lucide-loader-2" class="w-5 h-5 text-primary-500 animate-spin" />
        <p class="text-xs text-gray-400">Loading connected accounts…</p>
      </div>

      <div v-else-if="loadFailed" class="flex flex-col items-center justify-center py-8 px-4 rounded-xl border border-dashed border-red-200 dark:border-red-900 text-center">
        <UIcon name="i-lucide-circle-alert" class="w-8 h-8 text-red-500 mb-2" />
        <h3 class="text-sm font-medium text-gray-900 dark:text-white">Couldn't load connected accounts</h3>
        <p class="text-xs text-gray-500 dark:text-gray-400 mt-1 max-w-sm">This isn't the same as having none connected — try again before disconnecting anything.</p>
        <UButton size="xs" variant="soft" class="mt-3" icon="i-lucide-refresh-cw" @click="fetchAccounts">Retry</UButton>
      </div>

      <template v-else>
        <AccountReauthNotice v-if="needsReauth" action="disconnect a sign-in method" />

        <!-- Email / password row -->
        <div class="flex items-center justify-between p-3.5 rounded-xl border border-gray-100 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/30">
          <div class="flex items-center gap-3">
            <div class="w-9 h-9 rounded-lg bg-gray-100 dark:bg-gray-800 flex items-center justify-center">
              <UIcon name="i-lucide-mail" class="w-5 h-5 text-gray-500" />
            </div>
            <div>
              <p class="text-sm font-medium text-gray-900 dark:text-white">Email &amp; Password</p>
              <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                {{ hasPasswordAccount ? 'Active — change password in the section above' : 'Not set' }}
              </p>
            </div>
          </div>
          <UBadge v-if="hasPasswordAccount" color="success" variant="soft" size="sm">Connected</UBadge>
          <!-- Google/GitHub-only accounts set one through the reset link, emailed to them. -->
          <UButton v-else size="sm" variant="soft" :to="`/forgot-password?email=${encodeURIComponent(sessionUser?.email ?? '')}`">Set a password</UButton>
        </div>

        <!-- OAuth provider rows -->
        <div
          v-for="provider in PROVIDERS"
          :key="provider.id"
          class="flex items-center justify-between p-3.5 rounded-xl border border-gray-100 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/30"
        >
          <div class="flex items-center gap-3">
            <div class="w-9 h-9 rounded-lg bg-gray-100 dark:bg-gray-800 flex items-center justify-center">
              <UIcon :name="provider.icon" class="w-5 h-5 text-gray-700 dark:text-gray-300" />
            </div>
            <div>
              <p class="text-sm font-medium text-gray-900 dark:text-white">{{ provider.label }}</p>
              <p v-if="linkedProviderIds.has(provider.id)" class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
                Connected {{ formatLocalDate(accounts.find(a => a.providerId === provider.id)?.createdAt) }}
              </p>
              <p v-else class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">Not connected</p>
            </div>
          </div>

          <div>
            <UButton
              v-if="!linkedProviderIds.has(provider.id)"
              size="sm"
              variant="outline"
              :loading="linking === provider.id"
              icon="i-lucide-plus"
              @click="linkProvider(provider.id)"
            >
              Connect
            </UButton>
            <UButton
              v-else
              size="sm"
              color="error"
              variant="ghost"
              :loading="isRunning(`unlink:${provider.id}`)"
              icon="i-lucide-unlink"
              :disabled="accounts.filter(a => a.providerId !== provider.id).length === 0"
              :title="accounts.filter(a => a.providerId !== provider.id).length === 0
                ? 'Cannot disconnect your only login method'
                : `Disconnect ${provider.label}`"
              @click="unlinkProvider(provider.id)"
            >
              Disconnect
            </UButton>
          </div>
        </div>

        <p v-if="!hasPasswordAccount" class="text-xs text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
          <UIcon name="i-lucide-triangle-alert" class="w-3.5 h-3.5 shrink-0" />
          You have no password set. If you disconnect all social providers you will be locked out.
        </p>
      </template>
    </div>
  </UCard>
</template>

<script setup lang="ts">
// The account page on the accounts origin (central sign-in): who you are, the sites you
// belong to, and everything account-wide — password, passkeys, connected sign-in methods,
// your data, deleting the account. Nothing here is specific to one site.
import type { AccountSiteListing } from '#shared/lib/accounts-types'
import type { HostingSignupInfo } from '#shared/lib/hosting-types'
import { isTeamRole, type Role } from '@nuxflow/db/roles'

const { user } = useUserSession()
const { signOutAndLeave } = useUserSession()

const { data } = await useFetch<{ sites: AccountSiteListing[] }>('/api/accounts/sites', {
  headers: useRequestHeaders(['cookie']),
  default: () => ({ sites: [] }),
})

// On a hosting platform: the way to "My hosting" (sites, plans, billing).
const { data: hosting } = await useFetch<Pick<HostingSignupInfo, 'enabled'>>('/api/accounts/hosting', {
  default: () => ({ enabled: false }),
})

function siteLink(site: AccountSiteListing): string {
  const staff = isTeamRole(site.role as Role)
  // Through the site's own sign-in handoff, so it lands signed in.
  return `${site.origin}/_nuxflow/auth/start?${new URLSearchParams({ return_to: staff ? '/admin' : '/account' })}`
}

// Ends every session on the account — every browser, and with them every site session —
// then this one. (Signing out alone only ended this browser's, despite the button's name.)
// Not useAdminAction(): the page leaves straight away either way.
const signingOutEverywhere = ref(false)
const signingOut = ref(false)
async function signOutHere() {
  signingOut.value = true
  try {
    await signOutAndLeave()
  }
  finally {
    signingOut.value = false
  }
}
async function signOutEverywhere() {
  signingOutEverywhere.value = true
  try {
    await useAuthClient().revokeSessions()
  }
  catch (err) {
    console.error('[account] Revoking sessions failed:', err)
  }
  await signOutAndLeave()
}
</script>

<template>
  <div class="space-y-6">
    <div class="text-center">
      <UAvatar :src="user?.image ?? undefined" :alt="user?.name" size="xl" class="mb-3" />
      <h1 class="text-2xl font-bold text-gray-900 dark:text-white">{{ user?.name }}</h1>
      <p class="text-sm text-gray-500">{{ user?.email }}</p>
      <p class="mt-2 text-xs text-gray-400">One account for every site on this platform. This is the only place you'll ever enter your password.</p>
    </div>

    <AccountProfileCard />

    <UCard>
      <template #header>
        <p class="text-sm font-semibold text-gray-900 dark:text-white">Your sites</p>
      </template>
      <ul v-if="data.sites.length" class="divide-y divide-gray-100 dark:divide-gray-800">
        <li v-for="site in data.sites" :key="site.id" class="flex items-center justify-between gap-3 py-2">
          <div class="min-w-0">
            <p class="text-sm font-medium text-gray-900 dark:text-white truncate">{{ site.name }}</p>
            <p class="text-xs text-gray-400 truncate">{{ site.domain }} · {{ site.role.replace('_', ' ') }}</p>
          </div>
          <UButton :to="siteLink(site)" external size="xs" variant="soft" trailing-icon="i-lucide-arrow-up-right">Open</UButton>
        </li>
      </ul>
      <p v-else class="text-sm text-gray-500">You're not a member of any site yet.</p>
    </UCard>

    <UCard v-if="hosting.enabled">
      <div class="flex items-center justify-between gap-3">
        <div>
          <p class="text-sm font-semibold text-gray-900 dark:text-white">My hosting</p>
          <p class="text-xs text-gray-500">Your plans, billing, and starting a new site.</p>
        </div>
        <UButton to="/account/hosting" size="xs" variant="soft" trailing-icon="i-lucide-arrow-right">Open</UButton>
      </div>
    </UCard>

    <AccountSecurityPanel />
    <AccountDataAndDeletion />

    <div class="flex flex-col sm:flex-row gap-2">
      <!-- This browser only (QA BUG-036): the other button ends every device's sign-in too. -->
      <UButton block variant="outline" color="neutral" icon="i-lucide-log-out" :loading="signingOut" class="sm:flex-1" @click="signOutHere">
        Sign out
      </UButton>
      <UButton block variant="ghost" color="neutral" icon="i-lucide-log-out" :loading="signingOutEverywhere" class="sm:flex-1" @click="signOutEverywhere">
        Sign out of every site and device
      </UButton>
    </div>
  </div>
</template>

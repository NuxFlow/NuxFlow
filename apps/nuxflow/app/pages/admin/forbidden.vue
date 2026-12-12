<script setup lang="ts">
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Access Denied' })

// Two different situations land here. With a role on this site, the section is just above
// that role and the dashboard is a real way back. With no role at all (signed in with an
// account that belongs to *other* sites), /admin itself is off limits — linking to it
// bounced straight back here, so the button looked dead. Offer the site's public pages and
// the account's own list of sites instead.
const adminAccess = useAdminAccessState()
const noSiteRole = computed(() => {
  const access = adminAccess.value
  return access !== undefined && !access?.role && !access?.isSuperAdmin
})
const { central, accountsLink } = useAccounts()
// Sent here for a section the site's hosting plan doesn't include.
const route = useRoute()
const outsidePlan = computed(() => route.query.reason === 'plan' && !noSiteRole.value)
// Sent here for a hosting page (Customers, Plans, Usage, Pools) while the hosting switch is off.
const hostingOff = computed(() => route.query.reason === 'hosting' && Boolean(adminAccess.value?.isSuperAdmin))
const hosted = computed(() => Boolean(adminAccess.value?.hostingPlatform) && central)
</script>

<template>
  <div class="max-w-md mx-auto text-center space-y-4 py-16">
    <div class="w-14 h-14 rounded-2xl bg-red-50 dark:bg-red-900/30 flex items-center justify-center mx-auto">
      <UIcon name="i-lucide-shield-x" class="w-7 h-7 text-red-500" />
    </div>
    <div v-if="noSiteRole">
      <h1 class="text-xl font-bold text-gray-900 dark:text-white">You don't have access to this site</h1>
      <p class="text-sm text-gray-500 mt-1">
        You're signed in, but your account isn't a member of this site's team. If you should be, ask one of its admins to invite you.
      </p>
    </div>
    <div v-else-if="hostingOff">
      <h1 class="text-xl font-bold text-gray-900 dark:text-white">Hosting is switched off</h1>
      <p class="text-sm text-gray-500 mt-1">
        This page is for running NuxFlow as a hosting business. Turn on "Run this install as a hosting platform" under Super Admin → Platform to use it.
      </p>
    </div>
    <div v-else-if="outsidePlan">
      <h1 class="text-xl font-bold text-gray-900 dark:text-white">Not in your plan</h1>
      <p class="text-sm text-gray-500 mt-1">
        This site's plan doesn't include this section.<template v-if="hosted"> You can move to a plan that does from My hosting.</template>
      </p>
    </div>
    <div v-else>
      <h1 class="text-xl font-bold text-gray-900 dark:text-white">You don't have access to this</h1>
      <p class="text-sm text-gray-500 mt-1">
        Your role on this site doesn't include this section. If you think that's wrong, ask a site admin to check your role under Users.
      </p>
    </div>
    <div v-if="noSiteRole" class="flex flex-wrap justify-center gap-2">
      <UButton v-if="central" :to="accountsLink('/account')" external icon="i-lucide-layout-grid">
        Your sites
      </UButton>
      <UButton to="/" external icon="i-lucide-home" variant="soft">
        Go to this site's homepage
      </UButton>
    </div>
    <div v-else class="flex flex-wrap justify-center gap-2">
      <UButton v-if="hostingOff" to="/admin/super/platform" icon="i-lucide-server">
        Open Platform
      </UButton>
      <UButton v-if="outsidePlan && hosted" :to="accountsLink('/account/hosting')" external icon="i-lucide-arrow-up-circle">
        My hosting
      </UButton>
      <UButton to="/admin" icon="i-lucide-arrow-left" variant="soft">
        Back to dashboard
      </UButton>
    </div>
  </div>
</template>

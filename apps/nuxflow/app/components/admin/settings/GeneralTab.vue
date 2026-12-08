<script setup lang="ts">
import type { GeneralState } from '~/types/admin-settings'

const general = defineModel<GeneralState>('general', { required: true })
defineProps<{
  saving: boolean
  onSave: () => Promise<void>
}>()

// The server only accepts a domain change from a super admin of this site (domains are
// platform routing — see settings/index.patch.ts), so everyone else sees it read-only.
const access = useAdminAccessState()
const canEditDomain = computed(() => Boolean(access.value?.isSuperAdmin))

const dateFormatOptions = [
  { label: 'Medium (e.g. Nov 25, 2026)', value: 'medium' },
  { label: 'Short (e.g. 25/11/2026)', value: 'short' },
  { label: 'Long (e.g. November 25, 2026)', value: 'long' },
  { label: 'ISO (e.g. 2026-11-25)', value: 'iso' },
]

const weekStartOptions = [
  { label: 'Monday', value: 1 },
  { label: 'Sunday', value: 0 },
]

const maintenanceMode = computed({
  get: () => general.value.status === 'maintenance',
  set: (on: boolean) => { general.value.status = on ? 'maintenance' : 'active' },
})
</script>

<template>
  <UCard>
    <template #header><p class="text-sm font-semibold text-gray-900 dark:text-white">General settings</p></template>
    <div class="space-y-4">
      <UFormField label="Site name">
        <UInput v-model="general.name" placeholder="My Site" />
      </UFormField>
      <UFormField label="Site tagline" hint="Short phrase describing what your site is about (used as a fallback description).">
        <UInput v-model="general.tagline" maxlength="200" placeholder="Stories, guides, and updates" />
      </UFormField>
      <UFormField
        label="Primary domain"
        :hint="canEditDomain ? 'The primary domain this site runs on (e.g. nuxflow.dev)' : 'Managed by the platform operator — contact them to change it.'"
      >
        <UInput v-model="general.domain" placeholder="example.com" :disabled="!canEditDomain" />
      </UFormField>
      <UFormField label="Notification email" hint="The email address where contact form submissions will be sent. Falls back to your admin email address if empty.">
        <UInput v-model="general.notificationEmail" type="email" placeholder="you@domain.com" />
      </UFormField>
      <UFormField label="Default language">
        <SiteLanguageSelect v-model="general.locale" />
      </UFormField>
      <UFormField label="Timezone">
        <SiteTimezoneSelect v-model="general.timezone" />
      </UFormField>
      <div class="grid gap-4 sm:grid-cols-2">
        <UFormField label="Date format">
          <USelect v-model="general.dateFormat" :items="dateFormatOptions" class="w-full" />
        </UFormField>
        <UFormField label="Week starts on">
          <USelect v-model="general.weekStartsOn" :items="weekStartOptions" class="w-full" />
        </UFormField>
      </div>
      <div class="grid gap-4 sm:grid-cols-2 pt-2 border-t border-gray-200 dark:border-gray-800">
        <UFormField label="Blog page title" hint="Shown at /blog (leave blank for “Blog”).">
          <UInput v-model="general.blogTitle" maxlength="100" placeholder="Blog" />
        </UFormField>
        <UFormField label="Posts per page" hint="Number of posts shown per page at /blog (1–50).">
          <UInput v-model.number="general.postsPerPage" type="number" :min="1" :max="50" class="w-32" />
        </UFormField>
      </div>
      <div class="flex items-start justify-between gap-4 pt-2 border-t border-gray-200 dark:border-gray-800">
        <div>
          <p class="text-sm font-medium text-gray-900 dark:text-white">Maintenance mode</p>
          <p class="mt-0.5 text-xs text-gray-400">Show a holding page to visitors while you work on the site. Signed-in team members still see the live site.</p>
        </div>
        <USwitch v-model="maintenanceMode" />
      </div>

      <div class="flex items-start justify-between gap-4 pt-2">
        <div>
          <p class="text-sm font-medium text-gray-900 dark:text-white">Public registration</p>
          <p class="mt-0.5 text-xs text-gray-400">Allow visitors to create their own accounts on the public website. Required for self-service memberships.</p>
        </div>
        <USwitch v-model="general.allowPublicRegistration" />
      </div>

      <div class="flex items-start justify-between gap-4 pt-2">
        <div>
          <p class="text-sm font-medium text-gray-900 dark:text-white">Require two-step sign-in for staff</p>
          <p class="mt-0.5 text-xs text-gray-400">Require admins and editors to have an authenticator app or passkey set up before using the admin panel.</p>
        </div>
        <USwitch v-model="general.requireStaff2fa" />
      </div>

      <UFormField
        label="Stale content reminder (days)"
        hint="Notify authors when a published page hasn't been updated for this many days (30–3650, or 0 to turn off)."
      >
        <UInput v-model.number="general.staleContentDays" type="number" :min="0" :max="3650" class="w-36" />
      </UFormField>
    </div>
    <template #footer>
      <div class="flex justify-end">
        <UButton :loading="saving" @click="onSave">Save changes</UButton>
      </div>
    </template>
  </UCard>
</template>

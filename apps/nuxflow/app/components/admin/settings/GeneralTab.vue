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
</script>

<template>
  <UCard>
    <template #header><p class="text-sm font-semibold text-gray-900 dark:text-white">General settings</p></template>
    <div class="space-y-4">
      <UFormField label="Site name">
        <UInput v-model="general.name" placeholder="My Site" />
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
      <UFormField label="Site mode">
        <USelect
          v-model="general.status"
          :items="[{ label: 'Active', value: 'active' }, { label: 'Maintenance mode', value: 'maintenance' }]"
          class="w-full"
        />
        <p class="mt-1 text-xs text-gray-400">Maintenance mode shows a holding page to visitors.</p>
      </UFormField>

      <div class="flex items-start justify-between gap-4 pt-2">
        <div>
          <p class="text-sm font-medium text-gray-900 dark:text-white">Public registration</p>
          <p class="mt-0.5 text-xs text-gray-400">Allow visitors to create their own accounts on the public website. Required for self-service memberships.</p>
        </div>
        <USwitch v-model="general.allowPublicRegistration" />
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

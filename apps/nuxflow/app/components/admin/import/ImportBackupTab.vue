<script setup lang="ts">
const downloading = ref(false)
// Keep in step with buildBackup() (server/utils/backup-export.ts).
const INCLUDED = [
  'Pages, posts and their authors', 'Comments', 'Categories & tags', 'Content types and custom fields',
  'Menus', 'Forms', 'Redirects', 'Site settings', 'Inbox addresses', 'Media files and folders',
  'Themes (CSS)', 'Plugins (code)', 'Team members & roles', 'Membership tiers and class passes',
  'Products and downloads', 'Holiday-let calendars', 'Chatbot knowledge',
]
const includeSecrets = ref(false)
const toast = useToast()
// Not useAdminAction(): a raw fetch() (streamed download), whose interrupted-download
// error needs its own wording rather than the browser's "Failed to fetch".
async function downloadBackup() {
  downloading.value = true
  try {
    const res = await fetch(includeSecrets.value ? '/api/v1/backup?includeSecrets=1' : '/api/v1/backup')
    if (!res.ok) {
      const body = await res.json().catch(() => null) as { message?: string } | null
      throw new Error(body?.message || 'The backup could not be created.')
    }
    // The zip is streamed; a failure partway through rejects here rather than saving a
    // truncated file.
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `nuxflow-backup-${new Date().toISOString().slice(0, 10)}.zip`
    a.click()
    URL.revokeObjectURL(url)
  } catch (err) {
    toast.add({
      title: 'Backup failed',
      description: err instanceof Error && err.message !== 'Failed to fetch' ? err.message : 'The download was interrupted. Please try again.',
      color: 'error',
    })
  } finally {
    downloading.value = false
  }
}
</script>

<template>
  <UCard>
    <template #header>
      <div class="flex items-center gap-3">
        <div class="w-9 h-9 rounded-lg bg-green-50 dark:bg-green-900/30 flex items-center justify-center">
          <UIcon name="i-lucide-database-backup" class="w-5 h-5 text-green-600 dark:text-green-400" />
        </div>
        <div>
          <p class="font-semibold text-sm text-gray-900 dark:text-white">Download backup</p>
          <p class="text-xs text-gray-400">Download your whole site as one .zip file</p>
        </div>
      </div>
    </template>

    <div class="space-y-4">
      <UAlert
        icon="i-lucide-info"
        color="primary"
        variant="soft"
      >
        <template #title>
          <span class="text-primary-900 dark:text-primary-200 font-semibold">What's included</span>
        </template>
        <template #description>
          <span class="text-gray-800 dark:text-gray-200">
            A self-contained .zip file with all site data and media files. Restoring it on any NuxFlow site will re-upload your images to that site's configured media provider. Limit: 100 MB of media.
          </span>
        </template>
      </UAlert>

      <div class="grid grid-cols-2 gap-3 text-sm">
        <div v-for="item in INCLUDED" :key="item" class="flex items-center gap-2 text-gray-800 dark:text-gray-200 font-medium">
          <UIcon name="i-lucide-check" class="w-4 h-4 text-green-500 shrink-0" />
          {{ item }}
        </div>
      </div>

      <div class="space-y-2">
        <label class="flex items-start gap-2 text-sm cursor-pointer text-gray-700 dark:text-gray-300">
          <input v-model="includeSecrets" type="checkbox" class="mt-0.5 rounded text-primary-500">
          <span>
            <span class="font-medium text-gray-900 dark:text-white">Include passwords and API keys</span>
            <span class="block text-xs text-gray-500 dark:text-gray-400">Stripe, email and AI keys, sign-in secrets and push keys. Only needed when moving this site to another NuxFlow install. Without it, restoring leaves the target site's own keys alone.</span>
          </span>
        </label>

        <UAlert
          v-if="includeSecrets"
          icon="i-lucide-shield-alert"
          color="warning"
          variant="soft"
        >
          <template #title>
            <span class="font-semibold">Contains live credentials — treat it like a password</span>
          </template>
          <template #description>
            <span class="text-gray-800 dark:text-gray-200">
              The keys are stored in plain text inside the .zip so they can be restored on a differently-configured deployment. Store this file securely and never send it over an unencrypted channel.
            </span>
          </template>
        </UAlert>
      </div>

      <UAlert icon="i-lucide-info" color="neutral" variant="soft">
        <template #title>
          <span class="font-semibold">Not included</span>
        </template>
        <template #description>
          <span class="text-gray-800 dark:text-gray-200">
            People's own records stay out: orders, bookings, appointments, RSVPs, class pass holdings, gallery picks, form entries, mailing list subscribers, inbox messages, chatbot conversations, cookie consent records and page history (revisions). So do videos (they live in Cloudflare Stream), each person's notification settings and push subscriptions, and post-by-email addresses.
          </span>
          <span class="block mt-2 text-gray-800 dark:text-gray-200">
            Membership tiers (plan definitions) are backed up, but active subscriber billing state isn't — a copied subscription row would look migrated but silently desync, since your payment provider's webhook still points at the original deployment. If you move a site with paying subscribers, update that webhook afterward. API keys can't be restored either — only their one-way hash is ever stored — regenerate them on the target site.
          </span>
        </template>
      </UAlert>
    </div>

    <template #footer>
      <div class="flex justify-end">
        <UButton icon="i-lucide-download" :loading="downloading" @click="downloadBackup">
          Download backup
        </UButton>
      </div>
    </template>
  </UCard>
</template>

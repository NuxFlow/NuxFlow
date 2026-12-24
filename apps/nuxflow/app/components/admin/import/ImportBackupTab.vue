<script setup lang="ts">
import type { BackupFrequency, BackupScheduleResponse, BackupSnapshotEntry } from '#shared/lib/backup-schedule-types'

const downloading = ref(false)
// Keep in step with buildBackup() (server/utils/backup-export.ts).
const INCLUDED = [
  'Pages, posts and their authors', 'Comments', 'Categories & tags', 'Content types and custom fields',
  'Menus', 'Forms', 'Redirects', 'Site settings', 'Inbox addresses', 'Media files and folders',
  'Themes (CSS)', 'Plugins (code)', 'Team members & roles', 'Membership tiers and class passes',
  'Products and downloads', 'Holiday-let calendars', 'Teachers and rooms', 'Chatbot knowledge',
]
const includeSecrets = ref(false)
const toast = useToast()
const { run, isRunning } = useAdminAction()
const { confirm } = useConfirm()

// Automatic scheduled backups & past snapshots
const { data: scheduleData, refresh: refreshSchedule } = await useFetch<BackupScheduleResponse>('/api/v1/backup/schedule')

const scheduleForm = reactive({
  enabled: false,
  frequency: 'weekly' as BackupFrequency,
  dayOfWeek: 0,
  retentionCount: 7,
})

watch(() => scheduleData.value?.schedule, (s) => {
  if (!s) return
  scheduleForm.enabled = s.enabled
  scheduleForm.frequency = s.frequency
  scheduleForm.dayOfWeek = s.dayOfWeek
  scheduleForm.retentionCount = s.retentionCount
}, { immediate: true })

const frequencyOptions = [
  { label: 'Daily (3:00 AM UTC)', value: 'daily' },
  { label: 'Weekly (3:00 AM UTC)', value: 'weekly' },
]
const dayOptions = [
  { label: 'Sunday', value: 0 },
  { label: 'Monday', value: 1 },
  { label: 'Tuesday', value: 2 },
  { label: 'Wednesday', value: 3 },
  { label: 'Thursday', value: 4 },
  { label: 'Friday', value: 5 },
  { label: 'Saturday', value: 6 },
]

async function saveSchedule() {
  const url: string = '/api/v1/backup/schedule'
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, {
      method: 'PUT',
      body: {
        enabled: scheduleForm.enabled,
        frequency: scheduleForm.frequency,
        dayOfWeek: Number(scheduleForm.dayOfWeek),
        retentionCount: Number(scheduleForm.retentionCount),
      },
    })
    await refreshSchedule()
  }, { successTitle: 'Backup schedule saved', errorTitle: "Couldn't save backup schedule", key: 'save-schedule' })
}

async function runSnapshotNow() {
  const url: string = '/api/v1/backup/snapshots'
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'POST' })
    await refreshSchedule()
  }, { successTitle: 'Backup snapshot saved', errorTitle: "Couldn't create backup snapshot", key: 'run-snapshot' })
}

async function deleteSnapshot(snap: BackupSnapshotEntry) {
  const ok = await confirm({
    title: `Delete backup ${snap.filename}?`,
    description: 'This permanently removes the backup file from storage.',
    confirmLabel: 'Delete',
    color: 'error',
  })
  if (!ok) return
  const url = `/api/v1/backup/snapshots/${snap.id}`
  await run(async () => {
    await $fetch(url, { method: 'DELETE' })
    await refreshSchedule()
  }, { successTitle: 'Backup deleted', errorTitle: "Couldn't delete backup", key: `del:${snap.id}` })
}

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
    downloadBlob(`nuxflow-backup-${new Date().toISOString().slice(0, 10)}.zip`, blob)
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
  <div class="space-y-6">
    <UCard>
      <template #header>
        <div class="flex items-center gap-3">
          <div class="w-9 h-9 rounded-lg bg-primary/10 flex items-center justify-center">
            <UIcon name="i-lucide-database-backup" class="w-5 h-5 text-primary" />
          </div>
          <div>
            <p class="font-semibold text-sm text-highlighted">Download backup</p>
            <p class="text-xs text-muted">Download your whole site as one .zip file</p>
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
              People's operational records stay out: orders, bookings, appointments, RSVPs, class pass holdings, gallery picks, form entries, mailing list subscribers, inbox messages, chatbot conversations, cookie consent records, page history (revisions), unpublished changes to live pages (anything not yet Updated), team notes on pages and anything in the Trash. So do videos (they live in Cloudflare Stream), each person's notification settings and push subscriptions, and post-by-email addresses. Approved and pending comments (including guest commenter emails) and site team/member emails are included so authors and threads restore intact.
            </span>
            <span class="block mt-2 text-gray-800 dark:text-gray-200">
              Membership tiers (plan definitions) are backed up, but active subscriber billing state isn't — a copied subscription row would look migrated but silently desync, since your payment provider's webhook still points at the original deployment. If you move a site with paying subscribers, update that webhook afterward. API keys can't be restored either — only their one-way hash is ever stored — regenerate them on the target site. Connected AI apps aren't restored either: connect them again.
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

    <!-- Automatic scheduled backups -->
    <UCard v-if="scheduleData">
      <template #header>
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-3">
            <div class="w-9 h-9 rounded-lg bg-primary-50 dark:bg-primary-900/30 flex items-center justify-center">
              <UIcon name="i-lucide-clock" class="w-5 h-5 text-primary-600 dark:text-primary-400" />
            </div>
            <div>
              <p class="font-semibold text-sm text-gray-900 dark:text-white">Automatic backups</p>
              <p class="text-xs text-gray-400">Save restorable site data snapshots to R2 on a schedule (secrets excluded)</p>
            </div>
          </div>
          <USwitch v-model="scheduleForm.enabled" :disabled="!scheduleData.r2Configured" aria-label="Enable automatic backups" />
        </div>
      </template>

      <div class="space-y-4">
        <UAlert
          v-if="!scheduleData.r2Configured"
          color="warning"
          variant="soft"
          icon="i-lucide-triangle-alert"
          description="Automatic backups require an R2 bucket (the MEDIA_BUCKET binding in wrangler.toml)."
        />

        <UAlert
          v-if="scheduleData.schedule.lastError"
          color="error"
          variant="soft"
          icon="i-lucide-circle-alert"
          :title="'Last scheduled backup failed'"
          :description="scheduleData.schedule.lastError"
        />

        <div class="grid gap-3 sm:grid-cols-3">
          <UFormField label="Frequency">
            <USelect v-model="scheduleForm.frequency" :items="frequencyOptions" class="w-full" />
          </UFormField>
          <UFormField v-if="scheduleForm.frequency === 'weekly'" label="Day of week (UTC)">
            <USelect v-model="scheduleForm.dayOfWeek" :items="dayOptions" class="w-full" />
          </UFormField>
          <UFormField label="Keep last" help="1–30 backups">
            <UInput v-model.number="scheduleForm.retentionCount" type="number" :min="1" :max="30" class="w-full" />
          </UFormField>
        </div>

        <p v-if="scheduleData.schedule.lastRunAt" class="text-xs text-gray-400">
          Last snapshot: {{ formatLocalDate(scheduleData.schedule.lastRunAt) }}
        </p>
      </div>

      <template #footer>
        <div class="flex flex-wrap items-center justify-between gap-2">
          <UButton
            variant="soft"
            icon="i-lucide-play"
            :disabled="!scheduleData.r2Configured"
            :loading="isRunning('run-snapshot')"
            @click="runSnapshotNow"
          >
            Run backup now
          </UButton>
          <UButton :loading="isRunning('save-schedule')" @click="saveSchedule">
            Save schedule
          </UButton>
        </div>
      </template>
    </UCard>

    <!-- Past backups list -->
    <UCard v-if="scheduleData">
      <template #header>
        <div class="flex items-center justify-between">
          <p class="font-semibold text-sm text-gray-900 dark:text-white">Past backups</p>
          <span class="text-xs text-gray-400">{{ scheduleData.snapshots.length }} saved</span>
        </div>
      </template>

      <div v-if="scheduleData.snapshots.length" class="divide-y divide-gray-100 dark:divide-gray-800">
        <div v-for="snap in scheduleData.snapshots" :key="snap.id" class="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
          <div class="min-w-0">
            <div class="flex items-center gap-2">
              <span class="text-sm font-medium text-gray-900 dark:text-white truncate">{{ snap.filename }}</span>
              <UBadge color="neutral" variant="soft" size="xs" class="capitalize">{{ snap.trigger }}</UBadge>
            </div>
            <p class="text-xs text-gray-400">
              {{ formatLocalDate(snap.createdAt) }} · {{ formatBytes(snap.sizeBytes) }}
            </p>
          </div>
          <div class="flex items-center gap-1 shrink-0">
            <UButton
              :to="`/api/v1/backup/snapshots/${snap.id}`"
              external
              target="_blank"
              variant="ghost"
              size="xs"
              icon="i-lucide-download"
              :aria-label="`Download ${snap.filename}`"
            />
            <UButton
              variant="ghost"
              color="error"
              size="xs"
              icon="i-lucide-trash-2"
              :loading="isRunning(`del:${snap.id}`)"
              :aria-label="`Delete ${snap.filename}`"
              @click="deleteSnapshot(snap)"
            />
          </div>
        </div>
      </div>

      <p v-else class="text-sm text-gray-500 text-center py-4">
        No saved snapshots yet. Enable automatic backups above or click "Run backup now".
      </p>
    </UCard>
  </div>
</template>

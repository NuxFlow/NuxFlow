<script setup lang="ts">
import { unzipSync } from 'fflate'
import { SETTING_GROUPS } from '#shared/lib/setting-groups'
import { inspectBackupSummary, type BackupSummary } from '#shared/lib/backup-inspect'

const restoreFile = ref<File | null>(null)
const restoreWhat = ref(['content', 'taxonomies', 'menus', 'forms', 'redirects'])
// Same default as a theme bundle's demo import: the backup's pages go live, and this
// site's own pages at the same addresses are kept as drafts — nothing is lost, and a new
// site's starter Home page doesn't silently win over the backup's (QA, Dec 2026).
const restoreConflict = ref<'skip' | 'overwrite' | 'archive'>('archive')
// Upload progress (0–100) while the file is sent, then null while the server restores.
const uploadPercent = ref<number | null>(null)
const restoreStage = ref<'upload' | 'restore' | null>(null)
const settingsMode = ref<'replace' | 'keep'>('replace')
const settingsGroups = ref<string[]>(SETTING_GROUPS.filter(g => g.defaultOn).map(g => g.id))
const restoring = ref(false)
const isThemeBundle = ref(false)
const backupSummary = ref<BackupSummary | null>(null)
const { confirm } = useConfirm()
const restoreResult = ref<{
  result: {
    site: { updated: boolean }
    content: { created: number; updated: number; skipped: number }
    taxonomies: { created: number }
    terms: { created: number }
    menus: { created: number }
    forms: { created: number }
    settings: { updated: number; kept?: number; skipped?: number }
    themes: { created: number; updated: number; skipped: number }
    plugins: { created: number; updated: number; skipped: number; rejected: number }
    users: { created: number; updated: number; skipped: number }
    membershipTiers: { created: number; updated: number; skipped: number }
    redirects?: { created: number; updated: number; skipped: number }
    classPasses?: { created: number; updated: number; skipped: number }
    chatKnowledge?: { created: number; updated: number; skipped: number }
    comments?: { created: number; skipped: number }
    mailboxes?: { created: number; updated: number; skipped: number }
    products?: { restored: number; files: number }
    availability?: { feeds: number; blocks: number }
    planLimits?: string[]
    warnings?: string[]
  }
  media: { uploaded: number; skipped: number }
  /** Restores still allowed this hour, after this one. */
  restoresLeft?: number | null
} | null>(null)
const restoreError = ref('')
// Matches the restore route's limit (server/api/v1/restore.post.ts).
const RESTORES_PER_HOUR = 5

const restoreWhatOptions = [
  { value: 'content', label: 'Content (pages, posts, products, holiday-let calendars)' },
  { value: 'taxonomies', label: 'Categories & Tags' },
  { value: 'menus', label: 'Menus' },
  { value: 'forms', label: 'Forms' },
  { value: 'redirects', label: 'Redirects' },
  { value: 'settings', label: 'Site settings' },
  { value: 'site', label: 'Site info (name, locale, timezone)' },
  { value: 'themes', label: 'Themes (CSS)' },
  { value: 'plugins', label: 'Dynamic plugins (code)' },
  { value: 'users', label: 'Team members & roles' },
  { value: 'membershipTiers', label: 'Membership tiers & class passes' },
]

async function onRestoreFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0] ?? null
  restoreFile.value = file
  restoreResult.value = null
  restoreError.value = ''
  isThemeBundle.value = false
  backupSummary.value = null
  if (!file) return

  try {
    const buf = new Uint8Array(await file.arrayBuffer())
    const isZip = buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4B
    let jsonText: string

    if (isZip) {
      const rawEntries = unzipSync(buf, {
        filter: entry => ['backup.json', 'theme.css', 'demo.json'].includes(entry.name.replace(/\\/g, '/')),
      })
      const entries = Object.fromEntries(
        Object.entries(rawEntries).map(([name, data]) => [name.replace(/\\/g, '/'), data]),
      )
      if (!entries['backup.json']) {
        if (entries['theme.css'] || entries['demo.json']) {
          isThemeBundle.value = true
          return
        }
        restoreError.value = 'backup.json not found in zip — upload a NuxFlow backup .zip or .json file.'
        return
      }
      jsonText = new TextDecoder().decode(entries['backup.json'])
    } else {
      jsonText = new TextDecoder().decode(buf)
    }

    const parsed = JSON.parse(jsonText) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      restoreError.value = 'This file is not a valid NuxFlow backup.'
      return
    }
    const summary = inspectBackupSummary(parsed as Record<string, unknown>)
    backupSummary.value = summary
    if (summary.presentSections.length > 0) {
      // Keep `users` opt-in because restoring team members sends real invite emails.
      restoreWhat.value = summary.presentSections.filter(s => s !== 'users')
    }
  } catch {
    restoreError.value = 'Could not read this file — check that it is a valid NuxFlow .zip or .json backup.'
  }
}

async function runRestore() {
  if (!restoreFile.value) return
  const conflictSummary = restoreConflict.value === 'overwrite'
    ? 'Where this site already has a page, form or menu with the same address or name, it is replaced by the backup\'s.'
    : restoreConflict.value === 'archive'
      ? 'The backup\'s pages go live. Where this site already has one at the same address (such as Home), that one is kept as a draft.'
      : 'Where this site already has a page at the same address (such as Home), this site\'s stays and the backup\'s is left out.'
  const settingsNote = restoreWhat.value.includes('settings') && settingsMode.value === 'replace'
    ? ' Selected site settings will be replaced with values from the backup.'
    : ''
  const ok = await confirm({
    title: `Restore from ${restoreFile.value.name}?`,
    description: `Restoring ${restoreWhat.value.length} section${restoreWhat.value.length === 1 ? '' : 's'}. ${conflictSummary}${settingsNote}`,
    confirmLabel: 'Restore backup',
    color: restoreConflict.value === 'overwrite' ? 'warning' : 'primary',
  })
  if (!ok) return
  restoring.value = true
  restoreError.value = ''
  restoreResult.value = null
  try {
    const params = new URLSearchParams({
      what: restoreWhat.value.join(','),
      conflictMode: restoreConflict.value,
      settingsMode: settingsMode.value,
      settingsGroups: settingsGroups.value.join(','),
    })
    // The file is the whole body (not a form): the server streams it into storage and
    // reads it back a piece at a time, so a big backup fits in the Worker's memory.
    restoreResult.value = await sendRestore(`/api/v1/restore?${params}`, restoreFile.value)
  } catch (e: unknown) {
    const hasMessage = Boolean((e as { data?: { message?: string } } | null)?.data?.message)
    const retryAfter = Number((e as { data?: { data?: { retryAfter?: number } } } | null)?.data?.data?.retryAfter)
    restoreError.value = getErrorStatus(e) === 429
      ? `You've used this hour's ${RESTORES_PER_HOUR} restores (failed ones count too). Try again${retryAfter > 0 ? ` in about ${Math.max(1, Math.ceil(retryAfter / 60))} minute${Math.ceil(retryAfter / 60) === 1 ? '' : 's'}` : ' later'}.`
      : !hasMessage && (getErrorStatus(e) ?? 0) >= 500
      ? 'The restore stopped on the server before it finished, so some of it may not have been restored. Try again; if it keeps failing, restore the backup.json from inside the .zip on its own.'
      : getErrorMessage(e, 'Restore failed. Check the file and try again.')
  } finally {
    restoring.value = false
    restoreStage.value = null
    uploadPercent.value = null
  }
}

// Not $fetch: only XMLHttpRequest reports upload progress, and a big backup takes a while
// to send before the server starts restoring. Errors are shaped like $fetch's ({ status,
// data: { message } }) so getErrorMessage()/getErrorStatus() read them the same way.
function sendRestore(url: string, file: File): Promise<typeof restoreResult.value> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', url)
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    xhr.setRequestHeader('Accept', 'application/json')
    restoreStage.value = 'upload'
    uploadPercent.value = 0
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) uploadPercent.value = Math.round((e.loaded / e.total) * 100)
    }
    xhr.upload.onload = () => {
      uploadPercent.value = 100
      restoreStage.value = 'restore'
    }
    xhr.onload = () => {
      let data: unknown = null
      try { data = JSON.parse(xhr.responseText) } catch { /* not JSON (e.g. an error page) */ }
      if (xhr.status >= 200 && xhr.status < 300) resolve(data as typeof restoreResult.value)
      else reject(Object.assign(new Error(`Restore failed (${xhr.status})`), { status: xhr.status, statusCode: xhr.status, data }))
    }
    xhr.onerror = () => reject(new Error('The connection dropped while sending the backup. Check your connection and try again.'))
    xhr.send(file)
  })
}
</script>

<template>
  <UCard>
    <template #header>
      <div class="flex items-center gap-3">
        <div class="w-9 h-9 rounded-lg bg-orange-50 dark:bg-orange-900/30 flex items-center justify-center">
          <UIcon name="i-lucide-history" class="w-5 h-5 text-orange-600 dark:text-orange-400" />
        </div>
        <div>
          <p class="font-semibold text-sm text-gray-900 dark:text-white">Restore from backup</p>
          <p class="text-xs text-gray-400">Restore a backup downloaded from a NuxFlow site</p>
        </div>
      </div>
    </template>

    <div class="space-y-5">
      <UFormField label="Backup file (.zip or .json)">
        <div
          class="relative flex flex-col items-center justify-center gap-2 border-2 border-dashed border-gray-300 dark:border-gray-600 rounded-xl px-6 py-8 hover:border-primary-400 transition-colors cursor-pointer"
          @click="($refs.restoreFileInput as HTMLInputElement).click()"
        >
          <UIcon name="i-lucide-file-json" class="w-8 h-8 text-gray-400" />
          <p class="text-sm text-gray-500">
            <span v-if="restoreFile" class="font-medium text-gray-900 dark:text-white">{{ restoreFile.name }}</span>
            <span v-else>Click to select a NuxFlow backup file</span>
          </p>
          <p v-if="!restoreFile" class="text-xs text-gray-400">.zip (with images) or .json (content only)</p>
          <input ref="restoreFileInput" type="file" accept=".zip,.json" class="sr-only" @change="onRestoreFile">
        </div>
        <p class="text-xs text-gray-500 dark:text-gray-400 mt-2">
          Looking to install a theme or starter bundle (<code>theme.css</code> / <code>demo.json</code>)? Upload it in
          <NuxtLink to="/admin/themes" class="text-primary-600 dark:text-primary-400 underline">Admin → Themes</NuxtLink>.
        </p>
      </UFormField>

      <UAlert
        v-if="isThemeBundle"
        icon="i-lucide-palette"
        color="warning"
        variant="soft"
        title="This looks like a theme bundle, not a site backup"
        description="Theme and starter zips contain theme.css / demo.json rather than backup.json. Upload it under Admin → Themes instead."
      >
        <template #actions>
          <UButton to="/admin/themes" size="xs" color="warning" variant="solid">
            Go to Themes
          </UButton>
        </template>
      </UAlert>

      <UAlert
        v-else-if="backupSummary"
        icon="i-lucide-file-check"
        color="info"
        variant="soft"
        :title="backupSummary.counts.length ? `Found in backup: ${backupSummary.counts.join(', ')}` : 'Backup file looks empty'"
        :description="backupSummary.userCount ? 'Sections present in the file were selected automatically (Team members & roles stays unticked unless you want to invite them).' : 'Sections present in the file were selected automatically.'"
      />

      <UFormField label="What to restore">
        <div class="space-y-2">
          <label
            v-for="opt in restoreWhatOptions"
            :key="opt.value"
            class="flex items-center gap-2 text-sm cursor-pointer text-gray-700 dark:text-gray-300"
          >
            <input
              v-model="restoreWhat"
              type="checkbox"
              :value="opt.value"
              class="rounded text-primary-500"
            >
            {{ opt.label }}
          </label>
        </div>
      </UFormField>

      <UAlert
        v-if="restoreWhat.includes('users')"
        icon="i-lucide-users"
        color="warning"
        variant="soft"
        description="For any team member not already on this site, restoring creates a real account and emails them a set-password link — same as a normal invite. Never restores super admin access."
      />

      <div v-if="restoreWhat.includes('settings')" class="rounded-lg border border-gray-200 dark:border-gray-700 p-4 space-y-4">
        <UFormField label="Settings this site already has">
          <div class="flex flex-wrap gap-4">
            <label class="flex items-center gap-2 text-sm cursor-pointer text-gray-700 dark:text-gray-300">
              <input v-model="settingsMode" type="radio" value="replace" class="text-primary-500">
              Replace with the backup's
            </label>
            <label class="flex items-center gap-2 text-sm cursor-pointer text-gray-700 dark:text-gray-300">
              <input v-model="settingsMode" type="radio" value="keep" class="text-primary-500">
              Keep this site's (only fill in missing ones)
            </label>
          </div>
        </UFormField>

        <UFormField label="Which settings">
          <div class="space-y-2">
            <label
              v-for="group in SETTING_GROUPS"
              :key="group.id"
              class="flex items-start gap-2 text-sm cursor-pointer text-gray-700 dark:text-gray-300"
            >
              <input v-model="settingsGroups" type="checkbox" :value="group.id" class="mt-0.5 rounded text-primary-500">
              <span>
                {{ group.label }}
                <span class="block text-xs text-gray-500 dark:text-gray-400">{{ group.description }}</span>
              </span>
            </label>
          </div>
        </UFormField>
      </div>

      <UFormField label="When this site already has a page at the same address" hint="For example the Home page every new site starts with">
        <div class="space-y-2">
          <label class="flex items-start gap-2 text-sm cursor-pointer text-gray-700 dark:text-gray-300">
            <input v-model="restoreConflict" type="radio" value="archive" class="mt-0.5 text-primary-500" data-testid="restore-conflict-archive">
            <span>
              Use the backup's pages <span class="text-xs text-gray-500">(recommended)</span>
              <span class="block text-xs text-gray-500 dark:text-gray-400">The backup's pages go live; this site's own ones are kept as drafts.</span>
            </span>
          </label>
          <label class="flex items-start gap-2 text-sm cursor-pointer text-gray-700 dark:text-gray-300">
            <input v-model="restoreConflict" type="radio" value="overwrite" class="mt-0.5 text-primary-500" data-testid="restore-conflict-overwrite">
            <span>
              Replace this site's pages
              <span class="block text-xs text-gray-500 dark:text-gray-400">This site's pages are overwritten with the backup's. Use this to undo changes on the same site.</span>
            </span>
          </label>
          <label class="flex items-start gap-2 text-sm cursor-pointer text-gray-700 dark:text-gray-300">
            <input v-model="restoreConflict" type="radio" value="skip" class="mt-0.5 text-primary-500" data-testid="restore-conflict-skip">
            <span>
              Keep this site's pages
              <span class="block text-xs text-gray-500 dark:text-gray-400">The backup's page is left out wherever this site already has one.</span>
            </span>
          </label>
        </div>
      </UFormField>

      <div v-if="restoring" class="space-y-1.5" data-testid="restore-progress">
        <p class="text-sm text-gray-700 dark:text-gray-300">
          <template v-if="restoreStage === 'upload'">Sending the backup… {{ uploadPercent ?? 0 }}%</template>
          <template v-else>Restoring pages, settings and images. A big backup can take a minute or two; keep this tab open.</template>
        </p>
        <UProgress :model-value="restoreStage === 'upload' ? (uploadPercent ?? 0) : null" size="sm" />
      </div>

      <UAlert v-if="restoreError" icon="i-lucide-circle-x" color="error" variant="soft" :description="restoreError" />

      <UAlert
        v-if="restoreResult"
        icon="i-lucide-circle-check"
        color="success"
        variant="soft"
        title="Restore complete"
      >
        <template #description>
          <ul class="text-sm space-y-0.5 mt-1">
            <li v-if="restoreResult.result.site.updated">Site info: updated</li>
            <li>Content: {{ restoreResult.result.content.created }} created<span v-if="restoreResult.result.content.updated">, {{ restoreResult.result.content.updated }} updated</span>, {{ restoreResult.result.content.skipped }} skipped</li>
            <li v-if="restoreResult.result.content.skipped && restoreConflict === 'skip'" class="text-orange-500">
              {{ restoreResult.result.content.skipped }} of the backup's pages were left out because this site already had pages at those addresses, so this site's versions are the live ones. To use the backup's versions, restore again with “Use the backup's pages”.
            </li>
            <li>Taxonomies: {{ restoreResult.result.taxonomies.created }} created, {{ restoreResult.result.terms.created }} terms</li>
            <li>Menus: {{ restoreResult.result.menus.created }} created</li>
            <li>Forms: {{ restoreResult.result.forms.created }} created</li>
            <li v-if="restoreResult.result.settings.updated || restoreResult.result.settings.kept || restoreResult.result.settings.skipped">
              Settings: {{ restoreResult.result.settings.updated }} updated<span v-if="restoreResult.result.settings.kept">, {{ restoreResult.result.settings.kept }} kept as they were</span><span v-if="restoreResult.result.settings.skipped">, {{ restoreResult.result.settings.skipped }} not restored (group not ticked)</span>
            </li>
            <li v-if="restoreResult.result.themes.created || restoreResult.result.themes.updated || restoreResult.result.themes.skipped">
              Themes: {{ restoreResult.result.themes.created }} created<span v-if="restoreResult.result.themes.updated">, {{ restoreResult.result.themes.updated }} updated</span><span v-if="restoreResult.result.themes.skipped">, {{ restoreResult.result.themes.skipped }} skipped</span> (installed inactive — activate from Admin → Themes)
            </li>
            <li v-if="restoreResult.result.plugins.created || restoreResult.result.plugins.updated || restoreResult.result.plugins.skipped || restoreResult.result.plugins.rejected">
              Plugins: {{ restoreResult.result.plugins.created }} created<span v-if="restoreResult.result.plugins.updated">, {{ restoreResult.result.plugins.updated }} updated</span><span v-if="restoreResult.result.plugins.skipped">, {{ restoreResult.result.plugins.skipped }} skipped</span><span v-if="restoreResult.result.plugins.rejected" class="text-orange-500">, {{ restoreResult.result.plugins.rejected }} rejected (signature/checksum mismatch)</span> (installed inactive — activate from Admin → Plugins)
            </li>
            <li v-if="restoreResult.result.users.created || restoreResult.result.users.updated || restoreResult.result.users.skipped">
              Team members: {{ restoreResult.result.users.created }} created<span v-if="restoreResult.result.users.updated">, {{ restoreResult.result.users.updated }} updated</span><span v-if="restoreResult.result.users.skipped">, {{ restoreResult.result.users.skipped }} skipped</span>
            </li>
            <li v-if="restoreResult.result.membershipTiers.created || restoreResult.result.membershipTiers.updated || restoreResult.result.membershipTiers.skipped">
              Membership tiers: {{ restoreResult.result.membershipTiers.created }} created<span v-if="restoreResult.result.membershipTiers.updated">, {{ restoreResult.result.membershipTiers.updated }} updated</span><span v-if="restoreResult.result.membershipTiers.skipped">, {{ restoreResult.result.membershipTiers.skipped }} skipped</span>
            </li>
            <li v-if="restoreResult.result.redirects && (restoreResult.result.redirects.created || restoreResult.result.redirects.updated || restoreResult.result.redirects.skipped)">
              Redirects: {{ restoreResult.result.redirects.created }} created<span v-if="restoreResult.result.redirects.updated">, {{ restoreResult.result.redirects.updated }} updated</span><span v-if="restoreResult.result.redirects.skipped">, {{ restoreResult.result.redirects.skipped }} skipped</span>
            </li>
            <li v-if="restoreResult.result.classPasses && (restoreResult.result.classPasses.created || restoreResult.result.classPasses.updated || restoreResult.result.classPasses.skipped)">
              Class passes: {{ restoreResult.result.classPasses.created }} created<span v-if="restoreResult.result.classPasses.updated">, {{ restoreResult.result.classPasses.updated }} updated</span><span v-if="restoreResult.result.classPasses.skipped">, {{ restoreResult.result.classPasses.skipped }} skipped</span>
            </li>
            <li v-if="restoreResult.result.comments && (restoreResult.result.comments.created || restoreResult.result.comments.skipped)">
              Comments: {{ restoreResult.result.comments.created }} restored<span v-if="restoreResult.result.comments.skipped">, {{ restoreResult.result.comments.skipped }} skipped</span>
            </li>
            <li v-if="restoreResult.result.mailboxes && (restoreResult.result.mailboxes.created || restoreResult.result.mailboxes.updated || restoreResult.result.mailboxes.skipped)">
              Inbox addresses: {{ restoreResult.result.mailboxes.created }} created<span v-if="restoreResult.result.mailboxes.updated">, {{ restoreResult.result.mailboxes.updated }} updated</span><span v-if="restoreResult.result.mailboxes.skipped">, {{ restoreResult.result.mailboxes.skipped }} skipped</span>
            </li>
            <li v-if="restoreResult.result.chatKnowledge && (restoreResult.result.chatKnowledge.created || restoreResult.result.chatKnowledge.updated || restoreResult.result.chatKnowledge.skipped)">
              Chatbot knowledge: {{ restoreResult.result.chatKnowledge.created }} created<span v-if="restoreResult.result.chatKnowledge.updated">, {{ restoreResult.result.chatKnowledge.updated }} updated</span><span v-if="restoreResult.result.chatKnowledge.skipped">, {{ restoreResult.result.chatKnowledge.skipped }} skipped</span>
            </li>
            <li v-if="restoreResult.result.products?.restored">
              Products: {{ restoreResult.result.products.restored }} restored<span v-if="restoreResult.result.products.files">, {{ restoreResult.result.products.files }} download files</span>
            </li>
            <li v-if="restoreResult.result.availability && (restoreResult.result.availability.feeds || restoreResult.result.availability.blocks)">
              Holiday-let calendars: {{ restoreResult.result.availability.feeds }} followed calendars (their nights return at the next hourly sync), {{ restoreResult.result.availability.blocks }} blocked stays
            </li>
            <li v-for="warning in restoreResult.result.warnings ?? []" :key="warning" class="text-orange-500">
              {{ warning }}
            </li>
            <li v-if="restoreResult.result.planLimits?.length" class="text-orange-500">
              Some items were skipped because this site's plan is full: {{ restoreResult.result.planLimits.join(', ') }}.
            </li>
            <li v-if="restoreResult.media.uploaded">Media: {{ restoreResult.media.uploaded }} files uploaded<span v-if="restoreResult.media.skipped">, {{ restoreResult.media.skipped }} skipped</span></li>
          </ul>
          <p v-if="restoreResult.restoresLeft != null" class="text-xs text-gray-500 mt-2" data-testid="restores-left">
            {{ restoreResult.restoresLeft === 0 ? 'No more restores this hour.' : `${restoreResult.restoresLeft} more restore${restoreResult.restoresLeft === 1 ? '' : 's'} allowed this hour.` }}
          </p>
        </template>
      </UAlert>
    </div>

    <template #footer>
      <div class="flex items-center justify-between">
        <p class="text-xs text-gray-400">NuxFlow .zip (full) or .json (content only) backup files. Up to {{ RESTORES_PER_HOUR }} restores an hour; a failed one counts.</p>
        <UButton
          color="warning"
          :loading="restoring"
          :disabled="!restoreFile || isThemeBundle || restoreWhat.length === 0"
          icon="i-lucide-history"
          @click="runRestore"
        >
          Restore
        </UButton>
      </div>
    </template>
  </UCard>
</template>

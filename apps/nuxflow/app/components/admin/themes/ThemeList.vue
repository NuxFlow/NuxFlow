<script setup lang="ts">
// Installed themes grid + everything tightly coupled to it (install modal, the
// post-install demo-content offer, and the CSS editor modal) — kept together since
// they all read/write the same theme list state. Appearance and layout regions are
// separate, unrelated settings (own component, own fetch) — see AppearanceSection.vue
// and LayoutRegionsSection.vue.
import type { AdminTheme, ThemeUploadResult } from '#shared/lib/theme-types'

const { run, isRunning, toast } = useAdminAction()

const { data, refresh } = await useFetch<{ themes: AdminTheme[] }>('/api/v1/themes')
const installedThemes = computed(() => data.value?.themes ?? [])
const anyDbThemeActive = computed(() => installedThemes.value.some(t => t.isActive))
const defaultIsActive = computed(() => !anyDbThemeActive.value)

async function activate(id: string) {
  await run(async () => {
    await $fetch<Record<string, unknown>>(`/api/v1/themes/${id}/activate`, { method: 'POST' })
    await refresh()
  }, { successTitle: 'Theme activated', errorTitle: "Couldn't activate theme", key: `activate:${id}` })
}

async function preview(id: string) {
  const result = await run(
    () => $fetch<{ previewUrl: string }>(`/api/v1/themes/${id}/preview`, { method: 'POST' }),
    { errorTitle: "Couldn't generate preview", key: `preview:${id}` },
  )
  if (result) window.open(result.previewUrl, '_blank', 'noopener')
}

async function resetToDefault() {
  await run(async () => {
    await $fetch<Record<string, unknown>>('/api/v1/themes/reset', { method: 'POST' })
    await refresh()
  }, { successTitle: 'Reverted to default theme', errorTitle: "Couldn't reset theme", key: 'reset' })
}

// A single declarative modal (below), not two sequential useConfirm()-created overlay
// instances — the previous version opened a second programmatic confirm() the instant
// the first one's promise resolved, and the second dialog could fail to mount while the
// first was still tearing down (no console error, no network request — the delete simply
// never happened, which is exactly what was reported). Every other modal in this file
// already uses this same declarative v-model:open pattern with no such issue.
const deleteModalOpen = ref(false)
const deleteTarget = ref<AdminTheme | null>(null)
const deleteAlsoDemo = ref(false)

function deleteTheme(theme: AdminTheme) {
  deleteTarget.value = theme
  deleteAlsoDemo.value = false
  deleteModalOpen.value = true
}

async function confirmDeleteTheme() {
  const theme = deleteTarget.value
  if (!theme) return
  const deleteDemo = deleteAlsoDemo.value

  deleteModalOpen.value = false
  await run(async () => {
    await $fetch<Record<string, unknown>>(`/api/v1/themes/${theme.id}`, {
      method: 'DELETE',
      query: { deleteDemo: deleteDemo ? 'true' : 'false' },
    })
    await refresh()
  }, {
    successTitle: deleteDemo ? 'Theme and demo content deleted' : 'Theme deleted (content kept)',
    errorTitle: "Couldn't delete theme",
    key: `delete:${theme.id}`,
  })
  deleteTarget.value = null
}

// ── Theme upload (CSS paste or zip file) ─────────────────────────────────────

const uploadModal = ref(false)
const uploadMode = ref<'css' | 'zip'>('zip')
const uploadForm = reactive({ name: '', version: '1.0.0', css: '' })
const zipFile = ref<File | null>(null)

// After zip install: show demo import offer
const demoOfferThemeId = ref<string | null>(null)
const demoOfferSummary = ref<{ pages: number; posts: number; menus: number; forms: number } | null>(null)

function onZipFile(e: Event) {
  const input = e.target as HTMLInputElement
  zipFile.value = input.files?.[0] ?? null
}

async function uploadTheme() {
  await run(async () => {
    let result: ThemeUploadResult
    if (uploadMode.value === 'zip' && zipFile.value) {
      const fd = new FormData()
      fd.append('file', zipFile.value)
      result = await $fetch<ThemeUploadResult>('/api/v1/themes', { method: 'POST', body: fd })
    } else {
      result = await $fetch<ThemeUploadResult>('/api/v1/themes', {
        method: 'POST',
        body: { name: uploadForm.name, version: uploadForm.version, css: uploadForm.css },
      })
    }
    await refresh()
    uploadModal.value = false
    Object.assign(uploadForm, { name: '', version: '1.0.0', css: '' })
    zipFile.value = null

    if (result.failedImages?.length) {
      toast.add({
        title: `${result.failedImages.length} theme image(s) failed to upload`,
        description: `${result.failedImages.join(', ')} — your storage allowance may be full, or the upload failed. Free up space in Media (or try again), then reinstall the theme.`,
        color: 'warning',
      })
    }

    if (result.hasDemoContent && result.demoSummary) {
      demoOfferThemeId.value = result.id
      demoOfferSummary.value = result.demoSummary
    }
    return result
  }, {
    // The demo offer and the failed-images warning stand in for the plain success toast.
    successTitle: r => (r.hasDemoContent && r.demoSummary) || r.failedImages?.length ? undefined : 'Theme installed',
    errorTitle: "Couldn't install theme",
    key: 'upload',
  })
}

async function importDemoContent(themeId: string) {
  await run(async () => {
    await $fetch<Record<string, unknown>>(`/api/v1/themes/${themeId}/demo-import`, {
      method: 'POST',
      body: { what: ['content', 'taxonomies', 'menus', 'forms', 'settings', 'redirects'], conflictMode: 'archive' },
    })
    await refresh()
    demoOfferThemeId.value = null
    demoOfferSummary.value = null
  }, { successTitle: 'Theme activated and demo content imported', errorTitle: "Couldn't import demo content", key: 'demo' })
}

// ── CSS theme editor ──────────────────────────────────────────────────────────

const editModal = ref(false)
const editingTheme = ref<AdminTheme | null>(null)
const editCss = ref('')
const editThumbnail = ref('')
const thumbPickerOpen = ref(false)

const editCssLoading = ref(false)

async function duplicateTheme(theme: AdminTheme) {
  const url: string = `/api/v1/themes/${theme.id}/duplicate`
  await run(async () => {
    await $fetch<{ id: string; name: string }>(url, { method: 'POST' })
    await refresh()
  }, { successTitle: 'Theme duplicated', errorTitle: "Couldn't duplicate theme", key: `duplicate:${theme.id}` })
}

function exportTheme(theme: AdminTheme) {
  window.location.href = `/api/v1/themes/${theme.id}/export`
}

// Loads the stored stylesheet first: saving replaces it whole, so an empty box would wipe it.
async function openEdit(theme: AdminTheme) {
  editingTheme.value = theme
  editCss.value = ''
  editThumbnail.value = theme.settings?.thumbnail ?? ''
  editModal.value = true
  editCssLoading.value = true
  const url: string = `/api/v1/themes/${theme.id}/css`
  const result = await run(
    () => $fetch<{ css: string }>(url),
    { errorTitle: "Couldn't load this theme's CSS", key: 'css-load' },
  )
  editCssLoading.value = false
  if (result) editCss.value = result.css
  else editModal.value = false
}

async function saveCSS() {
  if (!editingTheme.value) return
  const id = editingTheme.value.id
  const prevThumb = editingTheme.value.settings?.thumbnail ?? ''
  const nextThumb = editThumbnail.value.trim()
  await run(async () => {
    const cssUrl: string = `/api/v1/themes/${id}/css`
    await $fetch<Record<string, unknown>>(cssUrl, {
      method: 'PATCH',
      body: { css: editCss.value },
    })
    if (nextThumb !== prevThumb) {
      const metaUrl: string = `/api/v1/themes/${id}`
      await $fetch<Record<string, unknown>>(metaUrl, {
        method: 'PATCH',
        body: { thumbnail: nextThumb || null },
      })
      await refresh()
    }
    editModal.value = false
  }, { successTitle: 'Theme updated — active on next page load', errorTitle: "Couldn't save theme", key: 'css' })
}
</script>

<template>
  <div class="space-y-3">
    <div class="flex items-center justify-between">
      <h2 class="text-sm font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide">Installed themes</h2>
      <UButton size="xs" icon="i-lucide-upload" @click="uploadModal = true">Install theme</UButton>
    </div>

    <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
      <!-- Built-in default — always shown, no DB row needed -->
      <UCard>
        <div class="aspect-video rounded-lg overflow-hidden mb-3 bg-gradient-to-br from-emerald-50 via-teal-50 to-cyan-100 dark:from-emerald-950/60 dark:via-teal-950/50 dark:to-cyan-950/60 border border-emerald-200/70 dark:border-emerald-800/50 p-2.5 flex flex-col justify-between relative">
          <!-- Miniature site wireframe preview -->
          <div class="flex items-center justify-between px-1.5 py-1 rounded bg-white/80 dark:bg-gray-900/70 backdrop-blur-sm">
            <span class="w-8 h-1.5 rounded-full bg-emerald-600/80 dark:bg-emerald-400/80" />
            <div class="flex items-center gap-1">
              <span class="w-4 h-1 rounded-full bg-gray-400/50" />
              <span class="w-4 h-1 rounded-full bg-gray-400/50" />
              <span class="w-4 h-1 rounded-full bg-gray-400/50" />
            </div>
          </div>
          <div class="my-auto py-1 text-center space-y-1.5">
            <span class="block w-24 h-2 rounded-full bg-gray-800/80 dark:bg-white/85 mx-auto" />
            <span class="block w-16 h-1.5 rounded-full bg-gray-500/45 dark:bg-gray-300/40 mx-auto" />
            <span class="inline-block w-10 h-2.5 rounded-full bg-emerald-600 dark:bg-emerald-400" />
          </div>
          <div class="grid grid-cols-3 gap-1.5">
            <div class="h-5 rounded bg-white/80 dark:bg-gray-900/70 border border-white/60 dark:border-gray-800" />
            <div class="h-5 rounded bg-white/80 dark:bg-gray-900/70 border border-white/60 dark:border-gray-800" />
            <div class="h-5 rounded bg-white/80 dark:bg-gray-900/70 border border-white/60 dark:border-gray-800" />
          </div>
        </div>
        <div class="flex items-center justify-between">
          <div>
            <p class="font-medium text-gray-900 dark:text-white text-sm">Default</p>
            <p class="text-xs text-gray-500 dark:text-gray-400">Built-in · always available</p>
          </div>
          <UBadge
            v-if="defaultIsActive"
            variant="subtle"
            color="primary"
            size="xs"
          >
            Active
          </UBadge>
          <UButton
            v-else
            size="xs"
            variant="outline"
            :loading="isRunning('reset')"
            @click="resetToDefault"
          >
            Use default
          </UButton>
        </div>
      </UCard>

      <!-- Themes from DB -->
      <UCard v-for="theme in installedThemes" :key="theme.id">
        <div
          class="aspect-video rounded-lg flex items-center justify-center mb-3 relative overflow-hidden"
          :class="theme.hasCss
            ? 'bg-gradient-to-br from-violet-500/20 to-indigo-500/20 dark:from-violet-900/40 dark:to-indigo-900/40'
            : 'bg-gradient-to-br from-primary-50 to-white dark:from-gray-800 dark:to-gray-900'"
        >
          <img
            v-if="theme.settings?.thumbnail"
            :src="theme.settings.thumbnail"
            :alt="`${theme.name} preview`"
            class="w-full h-full object-cover"
          >
          <div
            v-else
            class="w-full h-full p-2.5 flex flex-col justify-between"
            aria-hidden="true"
          >
            <div class="flex items-center justify-between px-1.5 py-1 rounded bg-white/75 dark:bg-gray-900/65">
              <span class="w-7 h-1.5 rounded-full bg-violet-500/70 dark:bg-violet-400/70" />
              <div class="flex items-center gap-1">
                <span class="w-3.5 h-1 rounded-full bg-gray-400/50" />
                <span class="w-3.5 h-1 rounded-full bg-gray-400/50" />
              </div>
            </div>
            <div class="my-auto py-1 text-center space-y-1.5">
              <span class="block w-20 h-2 rounded-full bg-gray-700/70 dark:bg-white/75 mx-auto" />
              <span class="block w-14 h-1.5 rounded-full bg-gray-500/40 dark:bg-gray-300/35 mx-auto" />
              <span class="inline-block w-9 h-2 rounded-full bg-violet-500/80 dark:bg-violet-400/80" />
            </div>
            <div class="grid grid-cols-3 gap-1.5">
              <div class="h-4 rounded bg-white/75 dark:bg-gray-900/65" />
              <div class="h-4 rounded bg-white/75 dark:bg-gray-900/65" />
              <div class="h-4 rounded bg-white/75 dark:bg-gray-900/65" />
            </div>
          </div>
          <UBadge
            color="info"
            variant="soft"
            size="xs"
            class="absolute top-2 right-2"
          >
            {{ theme.hasCss ? 'CSS' : 'Bundled' }}
          </UBadge>
        </div>
        <!-- Name on its own line, buttons under it: a row of buttons squeezed the name to one
             letter (QA GAP-013). -->
        <div class="space-y-2">
          <div class="min-w-0">
            <p class="font-medium text-gray-900 dark:text-white text-sm truncate" :title="theme.name">{{ theme.name }}</p>
            <p class="text-xs text-gray-500 dark:text-gray-400">v{{ theme.version }}</p>
          </div>
          <div class="flex items-center gap-1.5 flex-wrap">
            <UButton
              v-if="theme.hasCss"
              size="xs"
              variant="ghost"
              color="neutral"
              class="!text-gray-700 dark:!text-gray-300 hover:!bg-gray-100 dark:hover:!bg-gray-800"
              icon="i-lucide-pencil"
              title="Edit CSS & thumbnail"
              :aria-label="`Edit ${theme.name}`"
              @click="openEdit(theme)"
            />
            <UButton
              v-if="theme.hasCss"
              size="xs"
              variant="ghost"
              color="neutral"
              class="!text-gray-700 dark:!text-gray-300 hover:!bg-gray-100 dark:hover:!bg-gray-800"
              icon="i-lucide-copy"
              title="Duplicate theme"
              :aria-label="`Duplicate ${theme.name}`"
              :loading="isRunning(`duplicate:${theme.id}`)"
              @click="duplicateTheme(theme)"
            />
            <UButton
              v-if="theme.hasCss"
              size="xs"
              variant="ghost"
              color="neutral"
              class="!text-gray-700 dark:!text-gray-300 hover:!bg-gray-100 dark:hover:!bg-gray-800"
              icon="i-lucide-download"
              title="Export .zip"
              :aria-label="`Export ${theme.name}`"
              @click="exportTheme(theme)"
            />
            <UButton
              v-if="theme.hasCss && !theme.isActive"
              size="xs"
              variant="ghost"
              color="neutral"
              class="!text-gray-700 dark:!text-gray-300 hover:!bg-gray-100 dark:hover:!bg-gray-800"
              icon="i-lucide-eye"
              :loading="isRunning(`preview:${theme.id}`)"
              title="Preview"
              @click="preview(theme.id)"
            />
            <UButton
              v-if="theme.settings?.hasDemoContent"
              size="xs"
              variant="outline"
              color="info"
              class="!text-blue-700 dark:!text-blue-300 !bg-blue-50 dark:!bg-blue-950/20 hover:!bg-blue-100 dark:hover:!bg-blue-900/30 border border-blue-200 dark:border-blue-800 transition-colors"
              icon="i-lucide-sparkles"
              @click="importDemoContent(theme.id)"
            >
              Demo content
            </UButton>
            <UBadge
              v-if="theme.isActive"
              variant="subtle"
              color="primary"
              size="xs"
            >
              Active
            </UBadge>
            <UButton
              v-else
              size="xs"
              variant="outline"
              color="neutral"
              class="!text-gray-700 dark:!text-gray-300 hover:!bg-gray-50 dark:hover:!bg-gray-800 border border-gray-200 dark:border-gray-700 transition-colors"
              :loading="isRunning(`activate:${theme.id}`)"
              @click="activate(theme.id)"
            >
              Activate
            </UButton>
            <UButton
              v-if="theme.hasCss"
              size="xs"
              color="error"
              variant="ghost"
              icon="i-lucide-trash-2"
              :aria-label="`Delete ${theme.name}`"
              class="!text-red-500 dark:!text-red-400 hover:!bg-red-50 dark:hover:!bg-red-950/20"
              :loading="isRunning(`delete:${theme.id}`)"
              @click="deleteTheme(theme)"
            />
          </div>
        </div>
      </UCard>
    </div>

    <!-- How to add themes -->
    <UCard>
      <div class="space-y-4">
        <div class="flex gap-3">
          <div class="shrink-0 w-8 h-8 rounded-lg bg-primary-50 dark:bg-primary-900/20 flex items-center justify-center">
            <UIcon name="i-lucide-info" class="w-4 h-4 text-primary-500" />
          </div>
          <div class="space-y-1">
            <p class="text-sm font-medium text-gray-900 dark:text-white">Ways to theme your site</p>
            <p class="text-sm text-gray-500 dark:text-gray-400">
              <strong>Visual Customizer</strong> — point-and-click colours, fonts, and spacing, published as a theme.
              <strong>CSS themes</strong> — install a theme package (.zip) or a stylesheet with <strong>Install theme</strong>; it takes effect immediately, no redeploy needed.
              <strong>Header and footer</strong> — to replace their markup, pick a plugin block under Layout regions.
            </p>
          </div>
        </div>

        <div class="border-t border-gray-100 dark:border-gray-800 pt-4 space-y-2">
          <p class="text-sm font-medium text-gray-700 dark:text-gray-300">To build your own theme with the CLI:</p>
          <div class="flex items-start gap-2">
            <UBadge color="neutral" variant="soft" size="xs" class="mt-0.5 shrink-0 font-mono">1</UBadge>
            <div class="bg-gray-900 dark:bg-gray-950 rounded-lg px-4 py-2.5 font-mono text-xs text-green-400 flex-1">
              npx @nuxflow/cli theme create my-theme
            </div>
          </div>
          <div class="flex items-start gap-2">
            <UBadge color="neutral" variant="soft" size="xs" class="mt-0.5 shrink-0 font-mono">2</UBadge>
            <p class="text-xs text-gray-600 dark:text-gray-400 mt-0.5">Edit <span class="font-mono">theme.css</span>, then upload it here with <strong>Install theme</strong> → <strong>CSS only</strong> (or run <span class="font-mono">npx @nuxflow/cli theme deploy</span>) and click <strong>Activate</strong>.</p>
          </div>
        </div>
      </div>
    </UCard>

    <!-- Install theme modal -->
    <UModal v-model:open="uploadModal" title="Install theme">
      <template #body>
        <div class="space-y-4 p-1">
          <!-- Mode toggle -->
          <div class="flex gap-1 p-1 bg-gray-100 dark:bg-gray-800 rounded-xl w-fit">
            <button
              v-for="m in [{ value: 'zip', label: 'Theme package (.zip)' }, { value: 'css', label: 'CSS only' }]"
              :key="m.value"
              class="px-3 py-1.5 rounded-lg text-xs font-medium transition-colors"
              :class="uploadMode === m.value ? 'bg-white dark:bg-gray-900 shadow-sm' : 'text-gray-500'"
              @click="uploadMode = m.value as 'css' | 'zip'"
            >
              {{ m.label }}
            </button>
          </div>

          <!-- Zip upload -->
          <template v-if="uploadMode === 'zip'">
            <UAlert
              icon="i-lucide-info"
              color="info"
              variant="soft"
              description="A theme package is a .zip file containing theme.css (required), theme.json (metadata), and optionally demo.json (starter content)."
            />
            <div
              class="flex flex-col items-center justify-center gap-2 border-2 border-dashed border-gray-300 dark:border-gray-600 rounded-xl px-6 py-8 hover:border-primary-400 transition-colors cursor-pointer"
              @click="($refs.zipInput as HTMLInputElement).click()"
            >
              <UIcon name="i-lucide-package" class="w-8 h-8 text-gray-400" />
              <p class="text-sm text-gray-500">
                <span v-if="zipFile" class="font-medium text-gray-900 dark:text-white">{{ zipFile.name }}</span>
                <span v-else>Click to select a .zip theme package</span>
              </p>
              <input ref="zipInput" type="file" accept=".zip" class="sr-only" @change="onZipFile">
            </div>
          </template>

          <!-- CSS paste -->
          <template v-else>
            <p class="text-sm text-gray-500 dark:text-gray-400">
              Paste CSS directly. It will be injected as an inline
              <code class="font-mono text-xs bg-gray-100 dark:bg-gray-800 px-1 rounded">&lt;style&gt;</code>
              block — no redeploy required.
            </p>
            <div class="grid grid-cols-2 gap-3">
              <UFormField label="Theme name" required>
                <UInput v-model="uploadForm.name" placeholder="My Theme" />
              </UFormField>
              <UFormField label="Version">
                <UInput v-model="uploadForm.version" placeholder="1.0.0" class="font-mono" />
              </UFormField>
            </div>
            <UFormField label="CSS" required>
              <UTextarea
                v-model="uploadForm.css"
                :rows="10"
                placeholder=":root { --nuxflow-primary: #7c3aed; }"
                class="font-mono text-xs w-full"
              />
            </UFormField>
          </template>

          <div class="flex justify-end gap-2">
            <UButton color="neutral" variant="ghost" @click="uploadModal = false">Cancel</UButton>
            <UButton :loading="isRunning('upload')" icon="i-lucide-upload" @click="uploadTheme">Install</UButton>
          </div>
        </div>
      </template>
    </UModal>

    <!-- Demo content offer modal (shown after zip install if demo.json was present) -->
    <UModal
      :open="demoOfferThemeId !== null"
      title="Import demo content?"
      @update:open="(v) => { if (!v) { demoOfferThemeId = null; demoOfferSummary = null } }"
    >
      <template #body>
        <div class="space-y-4">
          <p class="text-sm text-gray-600 dark:text-gray-400">
            This theme includes starter content to help you get started quickly. You can import it now or skip and start from scratch.
          </p>
          <div v-if="demoOfferSummary" class="grid grid-cols-2 gap-2 text-sm">
            <div class="flex items-center gap-2 text-gray-600 dark:text-gray-400">
              <UIcon name="i-lucide-file-text" class="w-4 h-4 text-primary-500" />
              {{ demoOfferSummary.pages }} page{{ demoOfferSummary.pages !== 1 ? 's' : '' }}
            </div>
            <div class="flex items-center gap-2 text-gray-600 dark:text-gray-400">
              <UIcon name="i-lucide-pencil" class="w-4 h-4 text-primary-500" />
              {{ demoOfferSummary.posts }} post{{ demoOfferSummary.posts !== 1 ? 's' : '' }}
            </div>
            <div class="flex items-center gap-2 text-gray-600 dark:text-gray-400">
              <UIcon name="i-lucide-navigation" class="w-4 h-4 text-primary-500" />
              {{ demoOfferSummary.menus }} menu{{ demoOfferSummary.menus !== 1 ? 's' : '' }}
            </div>
            <div class="flex items-center gap-2 text-gray-600 dark:text-gray-400">
              <UIcon name="i-lucide-list-checks" class="w-4 h-4 text-primary-500" />
              {{ demoOfferSummary.forms }} form{{ demoOfferSummary.forms !== 1 ? 's' : '' }}
            </div>
          </div>
          <p class="text-xs text-gray-500 dark:text-gray-400 bg-blue-50/50 dark:bg-blue-950/15 p-2.5 rounded-lg border border-blue-100 dark:border-blue-900/30 flex items-start gap-2">
            <UIcon name="i-lucide-info" class="w-4 h-4 text-blue-500 shrink-0 mt-0.5" />
            <span><strong>Smart Archive Enabled:</strong> Conflicting pages (like an existing homepage) will be safely renamed and backed up as drafts, ensuring no data loss while the new theme imports cleanly.</span>
          </p>
        </div>
      </template>
      <template #footer>
        <UButton variant="ghost" @click="demoOfferThemeId = null; demoOfferSummary = null">
          Skip for now
        </UButton>
        <UButton
          :loading="isRunning('demo')"
          icon="i-lucide-sparkles"
          @click="demoOfferThemeId && importDemoContent(demoOfferThemeId)"
        >
          Import demo content
        </UButton>
      </template>
    </UModal>

    <!-- Delete theme confirmation modal -->
    <UModal
      v-model:open="deleteModalOpen"
      :title="`Delete the theme &quot;${deleteTarget?.name}&quot;?`"
      @update:open="(v) => { if (!v) deleteTarget = null }"
    >
      <template #body>
        <div class="space-y-4">
          <p class="text-sm text-gray-600 dark:text-gray-400">This action cannot be undone.</p>
          <UCheckbox
            v-if="deleteTarget?.settings?.hasDemoContent"
            v-model="deleteAlsoDemo"
            label="Also delete demo content"
            description="Removes the demo pages, menus and forms that came with this theme. Pages you've edited since, and your homepage, are kept. Left unchecked, everything is kept."
          />
        </div>
      </template>
      <template #footer>
        <UButton variant="ghost" color="neutral" @click="deleteModalOpen = false">Cancel</UButton>
        <UButton
          color="error"
          :loading="!!deleteTarget && isRunning(`delete:${deleteTarget.id}`)"
          @click="confirmDeleteTheme"
        >
          Delete
        </UButton>
      </template>
    </UModal>

    <!-- Edit CSS theme modal -->
    <UModal v-model:open="editModal" :title="`Edit CSS — ${editingTheme?.name}`">
      <template #body>
        <div class="space-y-4 p-1">
          <p class="text-sm text-gray-500 dark:text-gray-400">
            This is the theme's whole stylesheet. Saving replaces it with what's here, and the change shows on the next page load.
          </p>

          <!-- CSS quick-reference (collapsible) -->
          <details class="rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden text-xs">
            <summary class="flex items-center gap-1.5 px-3 py-2 bg-gray-50 dark:bg-gray-800/60 text-gray-600 dark:text-gray-400 font-medium cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden">
              <UIcon name="i-lucide-code-2" class="w-3.5 h-3.5 shrink-0" />
              CSS reference — available tokens &amp; selectors
            </summary>
            <div class="p-3 space-y-4 bg-white dark:bg-gray-900">

              <!-- Injected variables -->
              <div>
                <p class="font-semibold text-gray-700 dark:text-gray-300 mb-1.5">Injected from Appearance settings</p>
                <div class="font-mono space-y-0.5 text-gray-600 dark:text-gray-400">
                  <p><span class="text-primary-600 dark:text-primary-400">--nuxflow-primary</span>       <span class="text-gray-400">/* accent colour */</span></p>
                  <p><span class="text-primary-600 dark:text-primary-400">--nuxflow-on-primary</span>    <span class="text-gray-400">/* text on the accent colour */</span></p>
                  <p><span class="text-primary-600 dark:text-primary-400">--nuxflow-font</span>          <span class="text-gray-400">/* body font stack */</span></p>
                  <p><span class="text-primary-600 dark:text-primary-400">--nuxflow-heading-font</span>  <span class="text-gray-400">/* heading font stack */</span></p>
                  <p><span class="text-primary-600 dark:text-primary-400">--nuxflow-link</span>          <span class="text-gray-400">/* link colour (Customizer) */</span></p>
                  <p><span class="text-primary-600 dark:text-primary-400">--nuxflow-spacing-scale</span> <span class="text-gray-400">/* block padding multiplier */</span></p>
                  <p><span class="text-primary-600 dark:text-primary-400">--ui-radius</span>             <span class="text-gray-400">/* corner rounding */</span></p>
                </div>
              </div>

              <!-- Admin tokens -->
              <div>
                <p class="font-semibold text-gray-700 dark:text-gray-300 mb-1.5">Site header and background</p>
                <div class="font-mono space-y-0.5 text-gray-600 dark:text-gray-400">
                  <p>--glass-bg / --glass-border         <span class="text-gray-400">/* header bar */</span></p>
                  <p>--glass-xl-bg / --glass-xl-border   <span class="text-gray-400">/* sidebar */</span></p>
                  <p>--shadow-glass / --shadow-glass-hover</p>
                  <p>.mesh-bg                            <span class="text-gray-400">/* page background */</span></p>
                  <p>.nav-active                         <span class="text-gray-400">/* active nav item */</span></p>
                </div>
              </div>

              <!-- Canvas block selectors -->
              <div>
                <p class="font-semibold text-gray-700 dark:text-gray-300 mb-1.5">Canvas block selectors (public pages)</p>
                <div class="font-mono space-y-0.5 text-gray-600 dark:text-gray-400">
                  <p>.canvas-hero         <span class="text-gray-400">/* hero / banner */</span></p>
                  <p>.canvas-features     <span class="text-gray-400">/* feature grid */</span></p>
                  <p>.canvas-image        <span class="text-gray-400">/* image block (figure inside) */</span></p>
                  <p>.canvas-text         <span class="text-gray-400">/* rich text block */</span></p>
                  <p>.canvas-columns      <span class="text-gray-400">/* multi-column layout */</span></p>
                  <p>.canvas-testimonial  <span class="text-gray-400">/* testimonial card */</span></p>
                  <p>.canvas-cta          <span class="text-gray-400">/* call-to-action banner */</span></p>
                  <p>.canvas-spacer       <span class="text-gray-400">/* vertical spacer */</span></p>
                  <p>.nux-blocks          <span class="text-gray-400">/* outer canvas wrapper */</span></p>
                  <p>.nux-content         <span class="text-gray-400">/* TipTap prose (non-Canvas) */</span></p>
                </div>
              </div>

              <p class="text-gray-400 pt-1 border-t border-gray-100 dark:border-gray-800">
                Full reference with examples: <code class="bg-gray-100 dark:bg-gray-800 px-1 rounded">themes/default/assets/css/theme.css</code>
              </p>
            </div>
          </details>

          <UFormField label="Thumbnail image (optional)">
            <div class="flex items-center gap-2">
              <UInput v-model="editThumbnail" placeholder="https://… or choose from Media Library" class="flex-1" size="sm" />
              <UButton size="sm" variant="soft" icon="i-lucide-image" @click="thumbPickerOpen = true">Library</UButton>
              <UButton v-if="editThumbnail" size="sm" variant="ghost" color="neutral" icon="i-lucide-x" aria-label="Clear thumbnail" @click="editThumbnail = ''" />
            </div>
          </UFormField>

          <UFormField label="CSS" required>
            <UTextarea
              v-model="editCss"
              :rows="14"
              :disabled="editCssLoading"
              :placeholder="editCssLoading ? 'Loading the current CSS…' : 'Your theme CSS'"
              class="font-mono text-xs w-full"
            />
          </UFormField>

          <div class="flex justify-end gap-2">
            <UButton color="neutral" variant="ghost" @click="editModal = false">Cancel</UButton>
            <UButton :loading="isRunning('css')" :disabled="editCssLoading || !editCss.trim()" icon="i-lucide-save" @click="saveCSS">Save CSS</UButton>
          </div>
        </div>
      </template>
    </UModal>

    <UModal v-model:open="thumbPickerOpen" title="Choose theme thumbnail" :ui="{ content: 'sm:max-w-3xl' }">
      <template #body>
        <EditorMediaPicker @select="(f) => { editThumbnail = f.url; thumbPickerOpen = false }" />
      </template>
    </UModal>
  </div>
</template>

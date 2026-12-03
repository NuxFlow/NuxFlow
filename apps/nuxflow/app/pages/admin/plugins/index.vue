<script setup lang="ts">
import { describePermission } from '#shared/lib/plugin-permissions'
import type { AdminDynamicPlugin, AdminDynamicPluginsResponse, PluginStorageItem } from '#shared/lib/plugin-types'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Plugins' })

const { run, isRunning, toast } = useAdminAction()
const access = await fetchAdminAccess()
const isSuperAdmin = computed(() => !!access?.isSuperAdmin)

// Dynamic plugins
const { data: dynData, refresh: refreshDyn } = await useFetch<AdminDynamicPluginsResponse>('/api/v1/dynamic-plugins')
const dynItems = computed(() => dynData.value?.plugins ?? [])

const installModal = ref(false)
const updatingPlugin = ref<AdminDynamicPlugin | null>(null)
const packageFileInput = ref<HTMLInputElement | null>(null)
const jsonParseError = ref('')

const emptyForm = () => ({
  id: '',
  name: '',
  version: '',
  description: '',
  serverModule: '',
  serverChecksum: '',
  clientBundle: '',
  clientChecksum: '',
  blockDefinitions: '',
  definitionsChecksum: '',
  capabilities: '',
  capabilitiesChecksum: '',
  publisherPublicKey: '',
  signature: '',
})

const installForm = reactive(emptyForm())
const jsonPayloadText = ref('')

const matchedInstalledPlugin = computed(() =>
  updatingPlugin.value ?? dynItems.value.find(p => p.id === installForm.id.trim()) ?? null,
)
const isUpdateMode = computed(() => Boolean(matchedInstalledPlugin.value))

function openInstallModal() {
  updatingPlugin.value = null
  Object.assign(installForm, emptyForm())
  jsonPayloadText.value = ''
  jsonParseError.value = ''
  installModal.value = true
}

function openUpdateModal(plugin: AdminDynamicPlugin) {
  updatingPlugin.value = plugin
  Object.assign(installForm, emptyForm(), {
    id: plugin.id,
    name: plugin.name,
    description: plugin.description ?? '',
  })
  jsonPayloadText.value = ''
  jsonParseError.value = ''
  installModal.value = true
}

function applyJsonPayload(raw: string, showSuccessToast = true) {
  const trimmed = raw.trim()
  if (!trimmed) {
    jsonParseError.value = ''
    return
  }
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || typeof parsed.id !== 'string' || !parsed.id.trim()) {
      jsonParseError.value = 'Invalid plugin package: "id" is required.'
      return
    }
    if (updatingPlugin.value && parsed.id !== updatingPlugin.value.id) {
      jsonParseError.value = `This package is for "${parsed.id}", not "${updatingPlugin.value.id}".`
      return
    }
    jsonParseError.value = ''
    const str = (v: unknown) => (typeof v === 'string' ? v : '')
    installForm.id = str(parsed.id)
    installForm.name = str(parsed.name)
    installForm.version = str(parsed.version)
    installForm.description = str(parsed.description)
    installForm.serverModule = str(parsed.serverModule)
    installForm.serverChecksum = str(parsed.serverChecksum)
    installForm.clientBundle = str(parsed.clientBundle)
    installForm.clientChecksum = str(parsed.clientChecksum)
    installForm.blockDefinitions = str(parsed.blockDefinitions)
    installForm.definitionsChecksum = str(parsed.definitionsChecksum)
    installForm.capabilities = str(parsed.capabilities)
    installForm.capabilitiesChecksum = str(parsed.capabilitiesChecksum)
    installForm.publisherPublicKey = str(parsed.publisherPublicKey)
    installForm.signature = str(parsed.signature)
    if (showSuccessToast) {
      toast.add({ title: 'Plugin package loaded', color: 'success' })
    }
  }
  catch (e: unknown) {
    jsonParseError.value = e instanceof Error ? `Invalid JSON: ${e.message}` : 'Invalid JSON payload'
  }
}

async function onPackageFilePicked(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  try {
    const text = await file.text()
    jsonPayloadText.value = text
    applyJsonPayload(text, true)
  }
  catch {
    jsonParseError.value = 'Could not read the selected file.'
  }
}

async function dynSubmit() {
  const target = matchedInstalledPlugin.value
  const payload = {
    id: installForm.id.trim(),
    name: installForm.name,
    version: installForm.version,
    description: installForm.description,
    serverModule: installForm.serverModule || undefined,
    serverChecksum: installForm.serverChecksum || undefined,
    clientBundle: installForm.clientBundle || undefined,
    clientChecksum: installForm.clientChecksum || undefined,
    blockDefinitions: installForm.blockDefinitions || undefined,
    definitionsChecksum: installForm.definitionsChecksum || undefined,
    capabilities: installForm.capabilities || undefined,
    capabilitiesChecksum: installForm.capabilitiesChecksum || undefined,
    publisherPublicKey: installForm.publisherPublicKey || undefined,
    signature: installForm.signature || undefined,
  }

  if (target) {
    const url: string = `/api/v1/dynamic-plugins/${target.id}`
    const res = await run(async () => {
      const out = await $fetch<{ success: boolean; isActive: boolean; needsApproval?: boolean }>(url, {
        method: 'PUT',
        body: payload,
      })
      await refreshDyn()
      installModal.value = false
      updatingPlugin.value = null
      Object.assign(installForm, emptyForm())
      jsonPayloadText.value = ''
      jsonParseError.value = ''
      return out
    }, {
      successTitle: r => (r.needsApproval ? 'Plugin updated — review new permissions to re-enable' : 'Plugin updated'),
      errorTitle: "Couldn't update plugin",
      key: 'install',
    })
    if (res?.needsApproval) {
      const updated = dynItems.value.find(p => p.id === target.id)
      if (updated) {
        reviewPlugin.value = updated
        reviewOpen.value = true
      }
    }
    return
  }

  await run(async () => {
    const url: string = '/api/v1/dynamic-plugins'
    await $fetch<Record<string, unknown>>(url, { method: 'POST', body: payload })
    await refreshDyn()
    installModal.value = false
    Object.assign(installForm, emptyForm())
    jsonPayloadText.value = ''
    jsonParseError.value = ''
  }, { successTitle: 'Plugin installed', errorTitle: "Couldn't install plugin", key: 'install' })
}

async function dynResetTrust(plugin: AdminDynamicPlugin) {
  const ok = await useConfirm().confirm({
    title: `Reset publisher trust for "${plugin.name}"?`,
    description: 'This unpins the current publisher key so a future install can register a rotated key. Only do this if the publisher legitimately rotated their signing key.',
    confirmLabel: 'Reset trust',
    color: 'warning',
  })
  if (!ok) return
  const url: string = `/api/v1/dynamic-plugins/${plugin.id}/trust`
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'DELETE' })
    await refreshDyn()
  }, { successTitle: 'Publisher trust reset', errorTitle: "Couldn't reset publisher trust", key: `trust:${plugin.id}` })
}

// Enabling a plugin that asks for permissions goes through the review modal first; the
// approved list is sent with the request (the server refuses a list that doesn't match).
const reviewPlugin = ref<AdminDynamicPlugin | null>(null)
const reviewOpen = ref(false)
async function enablePlugin(plugin: AdminDynamicPlugin, approvedPermissions: string[]) {
  const url: string = `/api/v1/dynamic-plugins/${plugin.id}/enable`
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'POST', body: { approvedPermissions } })
    await refreshDyn()
    reviewOpen.value = false
  }, { successTitle: `${plugin.name} enabled`, errorTitle: "Couldn't enable plugin", key: 'enable' })
}

async function dynToggle(plugin: AdminDynamicPlugin) {
  if (!plugin.isActive) {
    if (plugin.missingRequiredSettings.length > 0) {
      toast.add({
        title: 'Configure required settings first',
        description: `Missing: ${plugin.missingRequiredSettings.join(', ')}`,
        color: 'warning',
      })
      openSettings(plugin)
      return
    }
    if (plugin.permissions.length > 0) {
      reviewPlugin.value = plugin
      reviewOpen.value = true
      return
    }
    await enablePlugin(plugin, [])
    return
  }
  const url: string = `/api/v1/dynamic-plugins/${plugin.id}/disable`
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'POST' })
    await refreshDyn()
  }, { successTitle: 'Plugin disabled', errorTitle: "Couldn't disable plugin" })
}

const settingsPlugin = ref<AdminDynamicPlugin | null>(null)
const settingsOpen = ref(false)
function openSettings(plugin: AdminDynamicPlugin) {
  settingsPlugin.value = plugin
  settingsOpen.value = true
}
watch(settingsOpen, (open) => {
  if (!open) refreshDyn()
})

// Plugin details & KV storage viewer
const detailsPlugin = ref<AdminDynamicPlugin | null>(null)
const detailsOpen = ref(false)
const detailsStorage = ref<PluginStorageItem[]>([])
const detailsLoading = ref(false)

async function openDetails(plugin: AdminDynamicPlugin) {
  detailsPlugin.value = plugin
  detailsStorage.value = []
  detailsOpen.value = true
  detailsLoading.value = true
  try {
    const res = await $fetch<{ storage?: PluginStorageItem[] }>(`/api/v1/dynamic-plugins/${plugin.id}/settings`, {
      query: { include: 'storage' },
    })
    if (detailsPlugin.value?.id === plugin.id) {
      detailsStorage.value = res.storage ?? []
    }
  } catch {
    detailsStorage.value = []
  } finally {
    detailsLoading.value = false
  }
}

async function clearPluginStorage(plugin: AdminDynamicPlugin, key?: string) {
  const ok = await useConfirm().confirm({
    title: key ? `Delete stored key "${key}"?` : `Clear all stored data for "${plugin.name}"?`,
    description: key
      ? 'The plugin will lose this stored value. This cannot be undone.'
      : 'Every key-value entry stored by this plugin on this site will be deleted. This cannot be undone.',
    confirmLabel: key ? 'Delete key' : 'Clear data',
  })
  if (!ok) return
  const url: string = `/api/v1/dynamic-plugins/${plugin.id}/settings`
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'PATCH', body: { action: 'clear-storage', ...(key ? { key } : {}) } })
    await refreshDyn()
    const updated = dynItems.value.find(p => p.id === plugin.id)
    if (updated) detailsPlugin.value = updated
    detailsStorage.value = key ? detailsStorage.value.filter(s => s.key !== key) : []
  }, { successTitle: key ? 'Stored key deleted' : 'Plugin storage cleared', errorTitle: "Couldn't clear plugin storage", key: 'clearStorage' })
}

async function dynUninstall(id: string, name: string) {
  const ok = await useConfirm().confirm({
    title: `Uninstall "${name}"?`,
    description: 'This removes the plugin’s code, its settings and all data it has stored.',
    confirmLabel: 'Uninstall',
  })
  if (!ok) return
  await run(async () => {
    await $fetch<Record<string, unknown>>(`/api/v1/dynamic-plugins/${id}`, { method: 'DELETE' })
    await refreshDyn()
  }, { successTitle: 'Plugin uninstalled', errorTitle: "Couldn't uninstall plugin" })
}

</script>

<template>
  <AdminPage title="Plugins" width="wide">

    <!-- Dynamic plugins -->
    <div class="space-y-3">
      <div class="flex items-center justify-between">
        <h2 class="text-sm font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide">Dynamic plugins</h2>
        <UButton size="xs" icon="i-lucide-upload" @click="openInstallModal">Upload plugin</UButton>
      </div>

      <div v-if="dynItems.length > 0" class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <UCard v-for="plugin in dynItems" :key="plugin.id">
          <div class="flex items-start justify-between gap-4">
            <div class="min-w-0">
              <div class="flex items-center gap-2 mb-0.5">
                <p class="font-semibold text-gray-900 dark:text-white">{{ plugin.name }}</p>
                <UBadge :color="plugin.isActive ? 'success' : 'neutral'" variant="soft" size="xs">
                  {{ plugin.isActive ? 'Active' : 'Inactive' }}
                </UBadge>
                <UBadge color="info" variant="soft" size="xs">Dynamic</UBadge>
                <UBadge v-if="!plugin.isActive && plugin.needsApproval && plugin.grantedPermissions.length > 0" color="warning" variant="soft" size="xs">Needs approval</UBadge>
                <UBadge v-if="!plugin.isActive && plugin.missingRequiredSettings.length > 0" color="warning" variant="soft" size="xs">Setup needed</UBadge>
              </div>
              <p class="text-xs text-gray-500 dark:text-gray-400 truncate">{{ plugin.id }} @ {{ plugin.version }}</p>
              <p v-if="plugin.description" class="text-xs text-gray-500 dark:text-gray-400 mt-1">{{ plugin.description }}</p>
              <div class="flex flex-wrap gap-x-3 gap-y-1 mt-1.5 text-xs text-gray-500 dark:text-gray-400">
                <span v-if="plugin.hasServer" class="flex items-center gap-1">
                  <UIcon name="i-lucide-server" class="w-3 h-3" /> Server
                </span>
                <span v-if="plugin.hasClient" class="flex items-center gap-1">
                  <UIcon name="i-lucide-monitor" class="w-3 h-3" /> Client
                </span>
                <span v-if="plugin.storageKeys > 0" class="flex items-center gap-1 tabular-nums">
                  <UIcon name="i-lucide-database" class="w-3 h-3" /> {{ formatBytes(plugin.storageBytes) }} ({{ plugin.storageKeys }})
                </span>
                <span>Installed {{ formatLocalDate(plugin.installedAt) }}</span>
              </div>
              <div v-if="plugin.permissions.length" class="flex flex-wrap gap-1 mt-2">
                <!-- A plain title attribute rather than <UTooltip> (which needs the <UApp> root in app.vue). -->
                <UBadge
                  v-for="perm in plugin.permissions"
                  :key="perm"
                  :title="perm"
                  :color="plugin.isActive && plugin.grantedPermissions.includes(perm) ? 'primary' : 'neutral'"
                  variant="outline"
                  size="xs"
                >
                  {{ describePermission(perm).title }}
                </UBadge>
              </div>
              <p v-else-if="plugin.hasServer" class="text-xs text-gray-400 dark:text-gray-500 mt-2">No permissions — runs fully sandboxed.</p>
            </div>

            <div class="flex flex-wrap items-center justify-end gap-1.5 shrink-0">
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                icon="i-lucide-info"
                title="Plugin details and stored data"
                :aria-label="`${plugin.name} details`"
                @click="openDetails(plugin)"
              />
              <UButton
                v-if="plugin.hasSettings"
                size="xs"
                color="neutral"
                variant="ghost"
                icon="i-lucide-settings"
                :aria-label="`${plugin.name} settings`"
                @click="openSettings(plugin)"
              />
              <UButton
                size="xs"
                color="neutral"
                variant="ghost"
                icon="i-lucide-refresh-cw"
                title="Update plugin"
                :aria-label="`Update ${plugin.name}`"
                @click="openUpdateModal(plugin)"
              />
              <UButton
                v-if="isSuperAdmin"
                size="xs"
                color="warning"
                variant="ghost"
                icon="i-lucide-key-round"
                title="Reset publisher trust"
                :aria-label="`Reset publisher trust for ${plugin.name}`"
                :loading="isRunning(`trust:${plugin.id}`)"
                @click="dynResetTrust(plugin)"
              />
              <UButton
                size="xs"
                :color="plugin.isActive ? 'neutral' : 'primary'"
                :icon="plugin.isActive ? 'i-lucide-pause' : 'i-lucide-play'"
                :variant="plugin.isActive ? 'outline' : 'solid'"
                @click="dynToggle(plugin)"
              >
                {{ plugin.isActive ? 'Disable' : 'Enable' }}
              </UButton>
              <UButton
                size="xs"
                color="error"
                variant="ghost"
                icon="i-lucide-trash-2"
                :aria-label="`Uninstall ${plugin.name}`"
                @click="dynUninstall(plugin.id, plugin.name)"
              />
            </div>
          </div>
        </UCard>
      </div>

      <UCard v-else>
        <div class="flex gap-3 items-start">
          <div class="shrink-0 w-8 h-8 rounded-lg bg-blue-50 dark:bg-blue-900/20 flex items-center justify-center">
            <UIcon name="i-lucide-zap" class="w-4 h-4 text-blue-500" />
          </div>
          <div class="space-y-1">
            <p class="text-sm font-medium text-gray-900 dark:text-white">No dynamic plugins installed</p>
            <p class="text-sm text-gray-500 dark:text-gray-400">
              Dynamic plugins run as isolated Cloudflare Workers. Upload a pre-built plugin bundle to install one without redeploying your site.
            </p>
          </div>
        </div>
      </UCard>
    </div>

    <!-- About dynamic plugins -->
    <div class="space-y-3">
      <h2 class="text-sm font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide">About dynamic plugins</h2>

      <UCard>
        <div class="space-y-4">
          <div class="flex gap-3">
            <div class="shrink-0 w-8 h-8 rounded-lg bg-primary-50 dark:bg-primary-900/20 flex items-center justify-center">
              <UIcon name="i-lucide-info" class="w-4 h-4 text-primary-500" />
            </div>
            <div class="space-y-1">
              <p class="text-sm font-medium text-gray-900 dark:text-white">Dynamic plugins run as isolated Cloudflare Workers</p>
              <p class="text-sm text-gray-500 dark:text-gray-400">
                Upload a pre-built plugin bundle to add new blocks and server-side functionality without redeploying your site.
                Each plugin runs in its own sandbox with no access to your database, accounts or the internet. It can only do what it asks for and you approve when enabling it, such as storing its own data, reading published content or connecting to a named service.
              </p>
            </div>
          </div>

          <div class="border-t border-gray-100 dark:border-gray-800 pt-3 flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
            <UIcon name="i-lucide-package-search" class="w-3.5 h-3.5 shrink-0" />
            A plugin comes from its author: they install it with the <span class="font-mono bg-gray-100 dark:bg-gray-800 px-1 py-0.5 rounded">nuxflow</span> command-line tool, or give you a file to upload here. Only install plugins from people you trust.
          </div>
        </div>
      </UCard>
    </div>

    <AdminPluginsPermissionReview
      v-if="reviewPlugin"
      v-model:open="reviewOpen"
      :plugin-name="reviewPlugin.name"
      :permissions="reviewPlugin.permissions"
      :granted-permissions="reviewPlugin.grantedPermissions"
      :loading="isRunning('enable')"
      @approve="enablePlugin(reviewPlugin!, $event)"
    />

    <AdminPluginsSettingsModal
      v-if="settingsPlugin"
      v-model:open="settingsOpen"
      :plugin-id="settingsPlugin.id"
      :plugin-name="settingsPlugin.name"
    />

    <!-- Plugin details & stored data modal -->
    <UModal v-model:open="detailsOpen" :title="detailsPlugin ? `${detailsPlugin.name} details` : 'Plugin details'">
      <template #body>
        <div v-if="detailsPlugin" class="space-y-4 text-sm">
          <dl class="grid grid-cols-2 gap-3 text-xs">
            <div>
              <dt class="text-gray-500">Plugin ID</dt>
              <dd class="font-mono text-gray-900 dark:text-white mt-0.5">{{ detailsPlugin.id }}</dd>
            </div>
            <div>
              <dt class="text-gray-500">Version</dt>
              <dd class="font-mono text-gray-900 dark:text-white mt-0.5">{{ detailsPlugin.version }}</dd>
            </div>
            <div>
              <dt class="text-gray-500">Installed</dt>
              <dd class="text-gray-900 dark:text-white mt-0.5">{{ formatLocalDate(detailsPlugin.installedAt) }}</dd>
            </div>
            <div>
              <dt class="text-gray-500">Last updated</dt>
              <dd class="text-gray-900 dark:text-white mt-0.5">{{ detailsPlugin.updatedAt ? formatLocalDate(detailsPlugin.updatedAt) : '—' }}</dd>
            </div>
            <div class="col-span-2">
              <dt class="text-gray-500">Publisher key fingerprint</dt>
              <dd class="font-mono text-gray-900 dark:text-white mt-0.5">{{ detailsPlugin.keyFingerprint ?? 'Unsigned' }}</dd>
            </div>
            <div class="col-span-2">
              <dt class="text-gray-500">Stored data</dt>
              <dd class="text-gray-900 dark:text-white mt-0.5 tabular-nums">
                {{ formatBytes(detailsPlugin.storageBytes) }} across {{ detailsPlugin.storageKeys }} {{ detailsPlugin.storageKeys === 1 ? 'key' : 'keys' }}
              </dd>
            </div>
          </dl>

          <div class="border-t border-gray-100 dark:border-gray-800 pt-3 space-y-2">
            <div class="flex items-center justify-between gap-2">
              <p class="text-xs font-semibold text-gray-500 uppercase tracking-wide">Stored keys</p>
              <UButton
                v-if="detailsPlugin.storageKeys > 0"
                size="xs"
                color="error"
                variant="soft"
                icon="i-lucide-trash-2"
                :loading="isRunning('clearStorage')"
                @click="clearPluginStorage(detailsPlugin)"
              >
                Clear all data
              </UButton>
            </div>
            <p v-if="detailsLoading" class="text-xs text-gray-400">Loading stored keys…</p>
            <ul v-else-if="detailsStorage.length" class="divide-y divide-gray-100 dark:divide-gray-800 max-h-60 overflow-y-auto rounded-lg border border-gray-100 dark:border-gray-800">
              <li v-for="entry in detailsStorage" :key="entry.key" class="flex items-center justify-between gap-2 px-3 py-2 text-xs">
                <div class="min-w-0">
                  <p class="font-mono text-gray-900 dark:text-white truncate">{{ entry.key }}</p>
                  <p class="text-gray-400 tabular-nums">{{ formatBytes(entry.size) }} · updated {{ formatLocalDate(entry.updatedAt) }}</p>
                </div>
                <UButton
                  size="xs"
                  color="error"
                  variant="ghost"
                  icon="i-lucide-x"
                  :aria-label="`Delete key ${entry.key}`"
                  @click="clearPluginStorage(detailsPlugin, entry.key)"
                />
              </li>
            </ul>
            <p v-else class="text-xs text-gray-400">No stored data for this plugin.</p>
          </div>
        </div>
      </template>
    </UModal>

    <!-- Dynamic plugin install / update modal -->
    <UModal v-model:open="installModal" :title="isUpdateMode ? `Update ${matchedInstalledPlugin?.name ?? installForm.id}` : 'Upload dynamic plugin'">
      <template #body>
        <div class="space-y-4 p-1 max-h-[80vh] overflow-y-auto pr-2">
          <UAlert
            v-if="isUpdateMode"
            icon="i-lucide-refresh-cw"
            color="info"
            variant="soft"
            title="In-place update"
            :description="`Updating ${matchedInstalledPlugin?.name} (${matchedInstalledPlugin?.version}) keeps its settings, stored data and approved permissions. If the new version asks for additional permissions, it will pause until you approve them.`"
          />
          <UAlert
            v-else
            icon="i-lucide-shield-alert"
            color="warning"
            variant="soft"
            title="Cryptographic Signature Required"
            description="Dynamic plugins must be signed with an ML-DSA-87 publisher key. Choose a signed JSON package file or paste its contents below."
          />

          <!-- File picker + JSON Paste Shortcut -->
          <div class="border border-gray-200 dark:border-gray-800 rounded-xl p-3 bg-gray-50/50 dark:bg-gray-900/30 space-y-2.5">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <span class="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wider flex items-center gap-1">
                <UIcon name="i-lucide-file-json" class="w-3.5 h-3.5" /> Load signed plugin package (.json)
              </span>
              <div class="flex items-center gap-1.5">
                <input ref="packageFileInput" type="file" accept=".json,application/json" class="hidden" @change="onPackageFilePicked">
                <UButton size="xs" variant="outline" icon="i-lucide-folder-open" @click="packageFileInput?.click()">Choose file</UButton>
                <UButton size="xs" variant="soft" :disabled="!jsonPayloadText.trim()" @click="applyJsonPayload(jsonPayloadText, true)">Apply JSON</UButton>
              </div>
            </div>
            <UTextarea
              v-model="jsonPayloadText"
              :rows="3"
              placeholder='Paste signed plugin JSON payload here, then click Apply JSON…'
              class="font-mono text-xs w-full"
              @blur="jsonPayloadText.trim() && applyJsonPayload(jsonPayloadText, false)"
            />
            <p v-if="jsonParseError" class="text-xs text-red-500">{{ jsonParseError }}</p>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <UFormField label="Plugin ID" required>
              <UInput v-model="installForm.id" placeholder="my-plugin" class="font-mono" :disabled="Boolean(updatingPlugin)" />
            </UFormField>
            <UFormField label="Version" required>
              <UInput v-model="installForm.version" placeholder="1.0.0" class="font-mono" />
            </UFormField>
          </div>

          <UFormField label="Display name" required>
            <UInput v-model="installForm.name" placeholder="My Plugin" />
          </UFormField>

          <UFormField label="Description">
            <UInput v-model="installForm.description" placeholder="What does this plugin do?" />
          </UFormField>

          <div class="grid grid-cols-2 gap-3">
            <UFormField label="Publisher Public Key" required>
              <UInput v-model="installForm.publisherPublicKey" placeholder="publisher key..." class="font-mono text-xs" />
            </UFormField>
            <UFormField label="Signature" required>
              <UInput v-model="installForm.signature" placeholder="signature..." class="font-mono text-xs" />
            </UFormField>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <UFormField label="Server Checksum (SHA-256)">
              <UInput v-model="installForm.serverChecksum" placeholder="server checksum..." class="font-mono text-xs" />
            </UFormField>
            <UFormField label="Client Checksum (SHA-256)">
              <UInput v-model="installForm.clientChecksum" placeholder="client checksum..." class="font-mono text-xs" />
            </UFormField>
          </div>

          <div class="grid grid-cols-2 gap-3">
            <UFormField label="Block Definitions Checksum (SHA-256)">
              <UInput v-model="installForm.definitionsChecksum" placeholder="definitions checksum..." class="font-mono text-xs" />
            </UFormField>
            <UFormField label="Capabilities Checksum (SHA-256)">
              <UInput v-model="installForm.capabilitiesChecksum" placeholder="capabilities checksum..." class="font-mono text-xs" />
            </UFormField>
          </div>

          <UFormField label="Server module (base64)" hint="Self-contained ES module exporting a fetch handler">
            <UTextarea v-model="installForm.serverModule" :rows="3" placeholder="base64-encoded server module..." class="font-mono text-xs w-full" />
          </UFormField>

          <UFormField label="Client bundle (base64)" hint="ES module exporting renderBlock(blockId, vue) — runs sandboxed in an iframe, never in this app">
            <UTextarea v-model="installForm.clientBundle" :rows="3" placeholder="base64-encoded client bundle..." class="font-mono text-xs w-full" />
          </UFormField>

          <UFormField label="Block definitions (base64)" hint="Raw text of src/blocks.json — plain data, never executed">
            <UTextarea v-model="installForm.blockDefinitions" :rows="3" placeholder="base64-encoded blocks.json..." class="font-mono text-xs w-full" />
          </UFormField>

          <UFormField label="Capabilities / permissions (base64)" hint="Raw text of capabilities.json — permissions and settings schema">
            <UTextarea v-model="installForm.capabilities" :rows="3" placeholder="base64-encoded capabilities.json..." class="font-mono text-xs w-full" />
          </UFormField>

          <div class="flex justify-end gap-2 border-t border-gray-100 dark:border-gray-800 pt-3">
            <UButton color="neutral" variant="ghost" @click="installModal = false">Cancel</UButton>
            <UButton :loading="isRunning('install')" :icon="isUpdateMode ? 'i-lucide-refresh-cw' : 'i-lucide-upload'" :disabled="Boolean(jsonParseError)" @click="dynSubmit">
              {{ isUpdateMode ? 'Update plugin' : 'Install plugin' }}
            </UButton>
          </div>
        </div>
      </template>
    </UModal>
  </AdminPage>
</template>

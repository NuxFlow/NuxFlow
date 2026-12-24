<script setup lang="ts">
import type { ApiKeySummary } from '#shared/lib/site-admin-types'
import type { OAuthConnectionListing } from '#shared/lib/oauth'
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'API keys' })

const { data, refresh } = await useFetch<{ apiKeys: ApiKeySummary[] }>('/api/v1/api-keys')
const keys = computed(() => data.value?.apiKeys ?? [])
// Apps connected by signing in (OAuth, server/utils/oauth/): admins see everyone's.
const { data: appData, refresh: refreshApps } = await useFetch<{ connections: OAuthConnectionListing[] }>('/_nuxflow/oauth/connections')
const apps = computed(() => appData.value?.connections ?? [])
const siteRole = useSiteRole()

const newKey = ref('')
const { run, isRunning } = useAdminAction()
const { confirm } = useConfirm()
const form = reactive({ name: '', scopes: ['read:content'] as string[], expires: 'never' })
const EXPIRY_OPTIONS = [
  { label: 'Never', value: 'never' },
  { label: 'In 30 days', value: '30' },
  { label: 'In 90 days', value: '90' },
  { label: 'In a year', value: '365' },
]
// What each scope opens. Content scopes work over MCP (AI assistants) and the public
// read API; the admin's own REST routes need a signed-in session (docs/mcp.md).
const ALL_SCOPE_OPTIONS = [
  { value: 'read:content', minRole: 'author' as const, label: 'Read content, media, menus and redirects (MCP and the content list API)' },
  { value: 'write:content', minRole: 'author' as const, label: 'Create and update content, media, menus and redirects (over MCP, within your site role)' },
  { value: 'read:personal', minRole: 'editor' as const, label: "Read people's data: form submissions, bookings, appointments, orders and the inbox (for AI assistants over MCP)" },
  { value: 'manage:plugins', minRole: 'admin' as const, label: 'Install and remove plugins (for the nuxflow CLI)' },
  { value: 'manage:themes', minRole: 'admin' as const, label: 'Upload and update themes (for the nuxflow CLI)' },
  { value: 'manage:settings', minRole: 'admin' as const, label: 'Change the look and basic settings (for AI assistants over MCP: colours, fonts, light/dark, site name)' },
]
const SCOPE_OPTIONS = computed(() => ALL_SCOPE_OPTIONS.filter(o => siteRole.can(o.minRole)))
// Plugins run code on this site, so a key that can install them is as powerful as an
// admin login. The server also requires the key's owner to still be an admin.
const grantsAdminPower = computed(() => form.scopes.some(s => s.startsWith('manage:')))

async function create() {
  const expiresAt = form.expires === 'never' ? undefined : new Date(Date.now() + Number(form.expires) * 86_400_000).toISOString()
  const res = await run(
    () => $fetch<{ id: string; key: string }>('/api/v1/api-keys', { method: 'POST', body: { name: form.name, scopes: form.scopes, expiresAt } }),
    { errorTitle: "Couldn't create the key", key: 'create' },
  )
  if (!res) return
  newKey.value = res.key
  Object.assign(form, { name: '', scopes: ['read:content'], expires: 'never' })
  await refresh()
}

// The site's MCP address and ready-to-paste lines for connecting an AI assistant (plan 25, F3).
// A key just created is put into the key line (it's on screen once anyway).
const mcpUrl = `${useRequestURL().origin}/api/v1/mcp`
const connectLines = computed(() => [
  { id: 'url', label: 'MCP server address (any app that takes one)', text: mcpUrl },
  { id: 'oauth', label: 'Claude Code, signing in (no key needed)', text: `claude mcp add --transport http nuxflow ${mcpUrl}` },
  { id: 'key', label: 'Claude Code, with a key', text: `claude mcp add --transport http nuxflow ${mcpUrl} --header "Authorization: Bearer ${newKey.value || 'YOUR_KEY'}"` },
])

async function copyLine(text: string, id: string) {
  await run(() => window.navigator.clipboard.writeText(text), { successTitle: 'Copied', errorTitle: "Couldn't copy", key: `copy:${id}` })
}

async function copyNewKey() {
  await run(() => window.navigator.clipboard.writeText(newKey.value), { successTitle: 'Key copied', errorTitle: "Couldn't copy the key" })
}

async function revoke(key: { id: string; name: string }) {
  const ok = await confirm({
    title: `Revoke "${key.name}"?`,
    description: 'Anything using this key (an AI assistant, the nuxflow CLI, an app) stops working straight away.',
    confirmLabel: 'Revoke key',
  })
  if (!ok) return
  await run(async () => {
    await $fetch<Record<string, unknown>>(`/api/v1/api-keys/${key.id}`, { method: 'DELETE' })
    await refresh()
  }, { successTitle: 'Key revoked', errorTitle: "Couldn't revoke the key", key: `revoke:${key.id}` })
}

async function disconnect(app: OAuthConnectionListing) {
  const ok = await confirm({
    title: `Disconnect ${app.clientName}?`,
    description: app.isMine
      ? 'It stops working on this site straight away. You can connect it again from the app.'
      : `It stops working for ${app.userName ?? 'this person'} straight away. They can connect it again from the app.`,
    confirmLabel: 'Disconnect',
  })
  if (!ok) return
  await run(async () => {
    await $fetch<{ ok: true }>('/_nuxflow/oauth/connections', { method: 'POST', body: { action: 'disconnect', id: app.id } })
    await refreshApps()
  }, { successTitle: 'App disconnected', errorTitle: "Couldn't disconnect the app", key: `disconnect:${app.id}` })
}

function expiryText(expiresAt: string | null): string {
  if (!expiresAt) return 'Never'
  return new Date(expiresAt).getTime() < Date.now() ? `Expired ${formatLocalDate(expiresAt)}` : formatLocalDate(expiresAt)
}
const columns = [
  { accessorKey: 'name', header: 'Name' },
  { accessorKey: 'ownerName', header: 'Acts as' },
  { accessorKey: 'scopes', header: 'Scopes' },
  { accessorKey: 'createdAt', header: 'Created' },
  { accessorKey: 'expiresAt', header: 'Expires' },
  { accessorKey: 'lastUsedAt', header: 'Last used' },
  { id: 'actions', header: actionsHeader },
]
</script>

<template>
  <AdminPage
    title="API Keys"
    :back-to="siteRole.can('admin') ? '/admin/settings' : undefined"
    back-label="Settings"
    width="default"
  >

    <!-- New key shown once -->
    <UAlert
      v-if="newKey"
      color="success"
      variant="soft"
      icon="i-lucide-key"
      title="API key created — copy it now, it won't be shown again"
    >
      <template #description>
        <code class="text-xs break-all">{{ newKey }}</code>
        <UButton size="xs" variant="ghost" icon="i-lucide-copy" class="ml-2" aria-label="Copy API key" @click="copyNewKey" />
      </template>
    </UAlert>

    <!-- Create form -->
    <UCard>
      <template #header><p class="text-sm font-semibold">Create API key</p></template>
      <div class="space-y-3">
        <div class="flex items-end gap-3">
          <UFormField label="Key name" class="flex-1">
            <UInput v-model="form.name" placeholder="My app" />
          </UFormField>
          <UFormField label="Expires">
            <USelect v-model="form.expires" :items="EXPIRY_OPTIONS" class="w-36" />
          </UFormField>
          <UButton :loading="isRunning('create')" :disabled="!form.name || form.scopes.length === 0" @click="create">Create</UButton>
        </div>
        <UFormField label="Scopes">
          <div class="flex flex-col gap-2">
            <UCheckbox
              v-for="opt in SCOPE_OPTIONS"
              :key="opt.value"
              :model-value="form.scopes.includes(opt.value)"
              :label="opt.label"
              @update:model-value="(checked) => {
                form.scopes = checked
                  ? [...form.scopes, opt.value]
                  : form.scopes.filter(s => s !== opt.value)
              }"
            />
          </div>
        </UFormField>
        <UAlert
          v-if="grantsAdminPower"
          color="warning"
          variant="soft"
          icon="i-lucide-shield-alert"
          title="Treat this key like an admin password"
          description="It can change the code, styling or settings of your site. Keep it out of shared files and repositories, and revoke it when you're done. It only works while you're still an admin of this site."
        />
      </div>
    </UCard>

    <!-- List -->
    <UCard>
      <div v-if="!keys.length" class="py-8 text-center space-y-2">
        <UIcon name="i-lucide-key" class="size-8 mx-auto text-gray-400" />
        <p class="text-sm font-medium text-gray-900 dark:text-white">No API keys yet</p>
        <p class="text-xs text-gray-500 max-w-md mx-auto">
          Create a key above to connect an AI assistant via MCP, the nuxflow CLI, or your own tools.
        </p>
      </div>
      <UTable v-else :data="keys" :columns="columns">
        <template #scopes-cell="{ row }">
          <div class="flex flex-wrap gap-1">
            <UBadge v-for="s in row.original.scopes" :key="s" variant="soft" size="xs">{{ s }}</UBadge>
          </div>
        </template>
        <template #ownerName-cell="{ row }">
          <span class="text-sm text-gray-600 dark:text-gray-300" :title="row.original.ownerEmail ?? undefined">{{ row.original.ownerName ?? 'Removed user' }}</span>
        </template>
        <template #createdAt-cell="{ row }">
          <span class="text-sm text-gray-400">{{ formatLocalDate(row.original.createdAt) }}</span>
        </template>
        <template #expiresAt-cell="{ row }">
          <span class="text-sm text-gray-400">{{ expiryText(row.original.expiresAt) }}</span>
        </template>
        <template #lastUsedAt-cell="{ row }">
          <span class="text-sm text-gray-400">{{ formatLocalDate(row.original.lastUsedAt, 'Never') }}</span>
        </template>
        <template #actions-cell="{ row }">
          <UButton variant="ghost" size="xs" icon="i-lucide-trash-2" color="error" :aria-label="`Revoke ${row.original.name}`" :loading="isRunning(`revoke:${row.original.id}`)" @click="revoke(row.original)" />
        </template>
      </UTable>
    </UCard>

    <!-- How to connect an AI assistant -->
    <UCard data-testid="mcp-connect">
      <template #header>
        <p class="text-sm font-semibold">Connect an AI assistant</p>
        <p class="text-xs text-gray-500 mt-1">Apps that speak MCP (Model Context Protocol) can work on this site as you. Apps that support signing in (Claude, ChatGPT) need no key: add the address and they'll ask you to sign in and choose what to allow. Others take a key from above.</p>
      </template>
      <ul class="space-y-3">
        <li v-for="line in connectLines" :key="line.id">
          <p class="text-xs text-gray-500 mb-1">{{ line.label }}</p>
          <div class="flex items-start gap-2">
            <code class="flex-1 text-xs break-all rounded bg-gray-50 dark:bg-gray-900 px-2 py-1.5">{{ line.text }}</code>
            <UButton size="xs" variant="ghost" icon="i-lucide-copy" :aria-label="`Copy: ${line.label}`" :loading="isRunning(`copy:${line.id}`)" @click="copyLine(line.text, line.id)" />
          </div>
        </li>
      </ul>
    </UCard>

    <!-- Apps connected by signing in -->
    <UCard data-testid="connected-apps">
      <template #header>
        <p class="text-sm font-semibold">Connected apps</p>
        <p class="text-xs text-gray-500 mt-1">AI apps that connected to this site by asking you to sign in and allow them, instead of using a key. Each one works as the person who allowed it, only through MCP.</p>
      </template>
      <p v-if="!apps.length" class="py-4 text-center text-sm text-gray-500">No apps connected yet.</p>
      <ul v-else class="divide-y divide-gray-100 dark:divide-gray-800">
        <li v-for="app in apps" :key="app.id" class="flex items-start justify-between gap-3 py-3">
          <div class="min-w-0 space-y-1">
            <p class="text-sm font-medium text-gray-900 dark:text-white">
              {{ app.clientName }} <span class="text-xs font-normal text-gray-500">{{ app.clientHost }}</span>
            </p>
            <p class="text-xs text-gray-500">
              {{ app.isMine ? 'Works as you' : `Works as ${app.userName ?? 'a removed user'}` }}
              · connected {{ formatLocalDate(app.createdAt) }} · last used {{ formatLocalDate(app.lastUsedAt, 'never') }}
            </p>
            <div class="flex flex-wrap gap-1">
              <UBadge v-for="s in app.scopes" :key="s" variant="soft" size="xs">{{ s }}</UBadge>
            </div>
          </div>
          <UButton variant="ghost" size="xs" color="error" icon="i-lucide-unplug" :loading="isRunning(`disconnect:${app.id}`)" @click="disconnect(app)">
            Disconnect
          </UButton>
        </li>
      </ul>
    </UCard>
  </AdminPage>
</template>

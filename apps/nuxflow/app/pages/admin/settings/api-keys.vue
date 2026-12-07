<script setup lang="ts">
import type { ApiKeySummary } from '#shared/lib/site-admin-types'
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'API keys' })

const { data, refresh } = await useFetch<{ apiKeys: ApiKeySummary[] }>('/api/v1/api-keys')
const keys = computed(() => data.value?.apiKeys ?? [])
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
  </AdminPage>
</template>

<script setup lang="ts">
import type { AuditLogEntry } from '#shared/lib/site-admin-types'
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Audit log' })

const PAGE_SIZE = 200
const page = ref(1)
const accumulated = ref<AuditLogEntry[]>([])
const hasMore = ref(false)
const loadingMore = ref(false)

// Filter by what changed.
const resource = ref('all')
const resourceOptions = [
  { label: 'Everything', value: 'all' },
  { label: 'Content', value: 'content_item' },
  { label: 'Settings', value: 'settings' },
  { label: 'People', value: 'user' },
  { label: 'Media', value: 'media' },
  { label: 'Menus', value: 'menu' },
  { label: 'Forms', value: 'form' },
  { label: 'Comments', value: 'comment' },
  { label: 'Redirects', value: 'redirect' },
  { label: 'Themes', value: 'theme' },
  { label: 'Plugins', value: 'dynamic_plugin' },
  { label: 'API keys', value: 'api_key' },
  { label: 'Site', value: 'site' },
]
function listQuery(n: number): Record<string, string> {
  return { page: String(n), limit: String(PAGE_SIZE), ...(resource.value !== 'all' ? { resource: resource.value } : {}) }
}

const { data } = await useFetch<{ logs: AuditLogEntry[] }>('/api/v1/audit-log', {
  query: computed(() => listQuery(1)),
  watch: [resource],
})

watch(data, (val) => {
  accumulated.value = val?.logs ?? []
  page.value = 1
  hasMore.value = (val?.logs?.length ?? 0) === PAGE_SIZE
}, { immediate: true })

const logs = computed(() => accumulated.value)

async function loadMore() {
  loadingMore.value = true
  try {
    const next = page.value + 1
    const res = await $fetch<{ logs: AuditLogEntry[] }>('/api/v1/audit-log', { query: listQuery(next) })
    accumulated.value = [...accumulated.value, ...res.logs]
    page.value = next
    hasMore.value = res.logs.length === PAGE_SIZE
  } finally {
    loadingMore.value = false
  }
}

type Color = 'success' | 'info' | 'error' | 'neutral' | 'primary'
const actionColor: Record<string, Color> = {
  create: 'success', update: 'info', delete: 'error', activate: 'success',
}

// `ai_assisted_update` etc.: a change AI suggested and this user reviewed and applied.
function baseAction(action: string) {
  return action.replace(/^ai_assisted_/, '')
}
function settingKeysText(keys: string[]) {
  const shown = keys.slice(0, 2).join(', ')
  return keys.length > 2 ? `${shown} +${keys.length - 2} more` : shown
}

function aiAssistText(a: NonNullable<AuditLogEntry['aiAssist']>) {
  return [a.instruction && `Asked: "${a.instruction}"`, a.summary, 'Suggested by AI, reviewed and applied by this user.'].filter(Boolean).join(' — ')
}

const columns = [
  { accessorKey: 'action', header: 'Action' },
  { accessorKey: 'resource', header: 'Resource' },
  { accessorKey: 'resourceId', header: 'ID' },
  { accessorKey: 'userName', header: 'Who' },
  { accessorKey: 'createdAt', header: 'When' },
]
</script>

<template>
  <AdminPage title="Audit log" back-to="/admin/settings" back-label="Settings" width="wide">
    <template #actions>
      <USelect v-model="resource" :items="resourceOptions" size="sm" class="w-44" aria-label="What changed" />
    </template>

    <UCard>
      <UTable :data="logs" :columns="columns">
        <template #action-cell="{ row }">
          <div class="flex items-center gap-1.5">
            <UBadge :color="actionColor[baseAction(row.original.action)] ?? 'neutral'" variant="soft" size="xs" class="capitalize">
              {{ baseAction(row.original.action) }}
            </UBadge>
            <UTooltip v-if="row.original.aiAssist" :text="aiAssistText(row.original.aiAssist)">
              <UBadge color="primary" variant="outline" size="xs" icon="i-lucide-sparkles">AI-assisted</UBadge>
            </UTooltip>
          </div>
        </template>
        <template #resourceId-cell="{ row }">
          <NuxtLink v-if="row.original.resource === 'content_item' && row.original.resourceId && row.original.action !== 'delete'" :to="`/admin/content/${row.original.resourceId}`" class="text-xs text-primary-500 hover:underline">Open</NuxtLink>
          <code v-else-if="row.original.resourceId" class="text-xs text-gray-400" :title="row.original.resourceId">{{ row.original.resourceId.slice(0, 12) }}…</code>
          <span v-else-if="row.original.settingKeys?.length" class="text-xs text-gray-500" :title="row.original.settingKeys.join(', ')">
            {{ settingKeysText(row.original.settingKeys) }}
          </span>
        </template>
        <template #userName-cell="{ row }">
          <span class="text-sm text-gray-600 dark:text-gray-300">{{ row.original.userName ?? (row.original.userId ? 'Deleted account' : 'System') }}</span>
        </template>
        <template #createdAt-cell="{ row }">
          <span class="text-xs text-gray-400">{{ formatLocalDateTime(row.original.createdAt) }}</span>
        </template>
      </UTable>
      <div v-if="hasMore" class="flex justify-center pt-3">
        <UButton variant="outline" color="neutral" size="sm" :loading="loadingMore" @click="loadMore">
          Load more
        </UButton>
      </div>
    </UCard>
  </AdminPage>
</template>

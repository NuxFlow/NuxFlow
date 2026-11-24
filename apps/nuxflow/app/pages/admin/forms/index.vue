<script setup lang="ts">
import type { AdminForm, AdminFormSummary, AdminFormsResponse } from '#shared/lib/form-types'
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Forms' })

// The contact form behind the Contact Form block: created automatically, fixed fields, so
// it opens its inbox rather than the form builder.
const isBuiltIn = (row: AdminFormSummary) => row.slug === 'contact'
const { data, refresh } = await useFetch<AdminFormsResponse>('/api/v1/forms')
const items = computed(() => data.value?.forms ?? [])
const { run, isRunning } = useAdminAction()
const { can } = useSiteRole()

// The address a Form block uses to show the form (Form block → "Form (slug)").
async function copySlug(slug: string) {
  await run(async () => { await navigator.clipboard.writeText(slug) }, { successTitle: `Copied "${slug}"`, errorTitle: "Couldn't copy" })
}

// A copy starts as a draft with "-copy" on its address, so it never goes live by surprise.
async function duplicate(row: AdminFormSummary) {
  await run(async () => {
    const form = await $fetch<AdminForm>(`/api/v1/forms/${row.id}`)
    const taken = new Set(items.value.map(f => f.slug))
    let slug = `${form.slug}-copy`
    for (let n = 2; taken.has(slug); n++) slug = `${form.slug}-copy-${n}`
    const result = await $fetch<{ id: string }>('/api/v1/forms', {
      method: 'POST',
      body: { name: `${form.name} (copy)`, slug, fields: form.fields, status: 'draft', notifications: form.notifications ?? undefined, redirectUrl: form.redirectUrl ?? undefined, successMessage: form.successMessage ?? undefined },
    })
    await navigateTo(`/admin/forms/${result.id}/edit`)
  }, { errorTitle: "Couldn't duplicate the form", key: `dup:${row.id}` })
}

const deleteTarget = ref<AdminFormSummary | null>(null)
async function confirmDelete() {
  const row = deleteTarget.value
  if (!row) return
  await run(async () => {
    await $fetch<unknown>(`/api/v1/forms/${row.id}`, { method: 'DELETE' })
    deleteTarget.value = null
    await refresh()
  }, { successTitle: 'Form deleted', errorTitle: "Couldn't delete the form", key: `delete:${row.id}` })
}

type Color = 'success' | 'neutral' | 'error' | 'primary'
const statusColor: Record<string, Color> = { active: 'success', draft: 'neutral', closed: 'error' }

const columns = [
  { accessorKey: 'name', header: 'Name' },
  { accessorKey: 'slug', header: 'Address' },
  { accessorKey: 'status', header: 'Status' },
  { accessorKey: 'submissionCount', header: 'Submissions' },
  { accessorKey: 'updatedAt', header: 'Updated' },
  { id: 'actions', header: actionsHeader },
]
</script>

<template>
  <div class="space-y-4">
    <div class="flex items-center justify-between">
      <h1 class="text-xl font-bold text-gray-900 dark:text-white">Forms</h1>
      <UButton to="/admin/forms/new/edit" icon="i-lucide-plus">New form</UButton>
    </div>

    <UCard>
      <UTable :data="items" :columns="columns">
        <template #name-cell="{ row }">
          <div class="flex items-center gap-2">
            <NuxtLink
              :to="isBuiltIn(row.original) ? `/admin/forms/${row.original.id}/submissions` : `/admin/forms/${row.original.id}/edit`"
              class="font-medium text-gray-900 dark:text-white hover:text-primary-500"
            >
              {{ row.original.name }}
            </NuxtLink>
            <UBadge v-if="isBuiltIn(row.original)" color="neutral" variant="outline" size="xs" title="Used by the Contact Form block. Its fields are fixed.">Built-in</UBadge>
          </div>
        </template>
        <template #slug-cell="{ row }">
          <button type="button" class="inline-flex items-center gap-1 font-mono text-xs text-gray-600 dark:text-gray-300 hover:text-primary-500" :title="`Copy ${row.original.slug} (for the Form block)`" @click="copySlug(row.original.slug)">
            {{ row.original.slug }}
            <UIcon name="i-lucide-copy" class="w-3 h-3" />
          </button>
        </template>
        <template #status-cell="{ row }">
          <UBadge :color="statusColor[row.original.status] ?? 'neutral'" variant="soft" size="xs" class="capitalize">{{ row.original.status }}</UBadge>
        </template>
        <template #submissionCount-cell="{ row }">
          <NuxtLink :to="`/admin/forms/${row.original.id}/submissions`" class="inline-flex items-center gap-2 text-sm text-gray-600 dark:text-gray-300 hover:text-primary-500">
            {{ row.original.submissionCount }}
            <UBadge v-if="row.original.newCount" color="warning" variant="soft" size="xs">{{ row.original.newCount }} new</UBadge>
          </NuxtLink>
        </template>
        <template #updatedAt-cell="{ row }">
          <span class="text-sm text-gray-400">{{ formatLocalDate(row.original.updatedAt) }}</span>
        </template>
        <template #actions-cell="{ row }">
          <div class="flex gap-1 justify-end">
            <UButton :to="`/admin/forms/${row.original.id}/submissions`" variant="ghost" size="xs" icon="i-lucide-inbox" :aria-label="`View submissions for ${row.original.name}`" />
            <UButton v-if="!isBuiltIn(row.original)" :to="`/admin/forms/${row.original.id}/edit`" variant="ghost" size="xs" icon="i-lucide-pencil" :aria-label="`Edit ${row.original.name}`" />
            <UButton v-if="!isBuiltIn(row.original)" variant="ghost" size="xs" icon="i-lucide-copy-plus" :loading="isRunning(`dup:${row.original.id}`)" :aria-label="`Duplicate ${row.original.name}`" @click="duplicate(row.original)" />
            <UButton v-if="!isBuiltIn(row.original) && can('admin')" variant="ghost" color="error" size="xs" icon="i-lucide-trash-2" :aria-label="`Delete ${row.original.name}`" @click="deleteTarget = row.original" />
          </div>
        </template>
      </UTable>
    </UCard>

    <UModal :open="!!deleteTarget" title="Delete this form?" @update:open="v => { if (!v) deleteTarget = null }">
      <template #body>
        <p class="text-sm text-gray-600 dark:text-gray-400">
          "{{ deleteTarget?.name }}" and all {{ deleteTarget?.submissionCount ?? 0 }} of its submissions will be deleted, with any files people uploaded. Pages that show this form will say it isn't available. This can't be undone.
        </p>
      </template>
      <template #footer>
        <UButton variant="ghost" color="neutral" @click="deleteTarget = null">Cancel</UButton>
        <UButton color="error" :loading="!!deleteTarget && isRunning(`delete:${deleteTarget.id}`)" @click="confirmDelete">Delete form</UButton>
      </template>
    </UModal>
  </div>
</template>

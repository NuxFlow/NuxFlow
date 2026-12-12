<script setup lang="ts">
import type { AdminMenu } from '#shared/lib/menu-types'
import { SITE_LANGUAGES } from '#shared/lib/site-locale'
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Navigation' })

const { data, refresh } = await useAsyncData('admin-menus', () =>
  $fetch<{ menus: AdminMenu[] }>('/api/v1/menus'), { server: false })

const menus = computed(() => data.value?.menus ?? [])

const LOCATION_LABELS: Record<string, string> = {
  header: 'Header',
  footer: 'Footer',
  sidebar: 'Sidebar',
}

const { run, isRunning } = useAdminAction()

// ── Create ────────────────────────────────────────────────────────────────────
const showCreate = ref(false)
const creating = computed(() => isRunning('create'))
const newName = ref('')
const newLocation = ref<'header' | 'footer' | 'sidebar' | null>(null)
const newLocationModel = computed({
  get: () => newLocation.value ?? undefined,
  set: (v: string | undefined) => { newLocation.value = (v as 'header' | 'footer' | 'sidebar') ?? null },
})

// 'site' = the site's own language (shown for every language without a menu of its own).
const newLocale = ref('site')
const localeOptions = [
  { label: 'Site language (all languages)', value: 'site' },
  ...SITE_LANGUAGES.map(l => ({ label: l.label, value: l.value })),
]
// Set when the modal is duplicating a menu: the new one starts with that menu's items.
const copyFrom = ref<AdminMenu | null>(null)

function openCreate() {
  copyFrom.value = null
  newName.value = ''
  newLocation.value = null
  newLocale.value = 'site'
  showCreate.value = true
}

function openDuplicate(menu: AdminMenu) {
  copyFrom.value = menu
  newName.value = `${menu.name} (copy)`.slice(0, 100)
  // No place yet: taking the original's place would move it off the site.
  newLocation.value = null
  newLocale.value = menu.locale ?? 'site'
  showCreate.value = true
}

const locationOptions = [
  { label: 'Header', value: 'header' },
  { label: 'Footer', value: 'footer' },
  { label: 'Sidebar', value: 'sidebar' },
]

async function createMenu() {
  if (!newName.value.trim()) return
  const result = await run(() => $fetch<{ id: string }>('/api/v1/menus', {
    method: 'POST',
    body: {
      name: newName.value.trim(),
      location: newLocation.value,
      locale: newLocale.value === 'site' ? null : newLocale.value,
      ...(copyFrom.value && { copyFrom: copyFrom.value.id }),
    },
  }), { errorTitle: copyFrom.value ? "Couldn't duplicate menu" : "Couldn't create menu", key: 'create' })
  if (!result) return
  showCreate.value = false
  copyFrom.value = null
  await navigateTo(`/admin/menus/${result.id}`)
}

// ── Delete ────────────────────────────────────────────────────────────────────
const deleteId = ref<string | null>(null)
const deleting = computed(() => isRunning('delete'))
const deleteConfirmInput = ref('')

const isDeleteOpen = computed({
  get: () => !!deleteId.value,
  set: (v) => {
    if (!v) {
      deleteId.value = null
      deleteConfirmInput.value = ''
    }
  },
})

async function doDelete() {
  if (!deleteId.value) return
  const id = deleteId.value
  await run(async () => {
    await $fetch<Record<string, unknown>>(`/api/v1/menus/${id}`, { method: 'DELETE' })
    deleteId.value = null
    await refresh()
  }, { successTitle: 'Menu deleted', errorTitle: "Couldn't delete menu", key: 'delete' })
}

onMounted(() => { if (!data.value) refresh() })
</script>

<template>
  <AdminPage
    title="Navigation"
    description="Manage menus for your site header, footer, and sidebar."
    width="wide"
  >
    <template #actions>
      <UButton icon="i-lucide-plus" @click="openCreate">New menu</UButton>
    </template>

    <!-- Empty state -->
    <div v-if="menus.length === 0" class="text-center py-16 bg-default rounded-xl border border-default">
      <UIcon name="i-lucide-navigation" class="w-10 h-10 text-muted mx-auto mb-3" />
      <p class="font-medium text-highlighted">No menus yet</p>
      <p class="text-sm text-muted mt-1 mb-4">Create a menu and assign it to a location on your site.</p>
      <UButton variant="outline" color="neutral" icon="i-lucide-plus" @click="openCreate">Create your first menu</UButton>
    </div>

    <!-- Menu cards -->
    <div v-else class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
      <NuxtLink
        v-for="menu in menus"
        :key="menu.id"
        :to="`/admin/menus/${menu.id}`"
        class="group bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-800 p-5 hover:border-primary-400 hover:shadow-sm transition-all"
      >
        <div class="flex items-start justify-between gap-3">
          <div class="flex-1 min-w-0">
            <div class="flex items-center gap-2 mb-1">
              <UIcon name="i-lucide-menu" class="w-4 h-4 text-gray-400 shrink-0" />
              <span class="font-semibold text-gray-900 dark:text-white truncate group-hover:text-primary-600 transition-colors">
                {{ menu.name }}
              </span>
            </div>
            <div class="flex items-center gap-2 flex-wrap">
              <UBadge v-if="menu.location" variant="soft" size="xs" color="primary">
                {{ LOCATION_LABELS[menu.location] ?? menu.location }}
              </UBadge>
              <UBadge v-if="menu.locale" variant="soft" size="xs" color="neutral" class="uppercase">{{ menu.locale }}</UBadge>
              <!-- Copies kept when a starter or restore replaced a menu (QA GAP-013): say what they are. -->
              <span v-if="!menu.location && /\(Backup — /.test(menu.name)" class="text-xs text-gray-500">
                Kept when a starter or restore replaced it · not shown on the site · safe to delete
              </span>
              <span v-else-if="!menu.location" class="text-xs text-gray-500">Not shown on the site</span>
              <span class="text-xs text-gray-400">
                {{ (menu.items as unknown[]).length }} item{{ (menu.items as unknown[]).length === 1 ? '' : 's' }}
              </span>
            </div>
          </div>
          <UButton
            variant="ghost"
            size="xs"
            icon="i-lucide-copy"
            color="neutral"
            class="shrink-0"
            :aria-label="`Duplicate ${menu.name}`"
            data-testid="menu-duplicate"
            @click.prevent="openDuplicate(menu)"
          />
          <UButton
            variant="ghost"
            size="xs"
            icon="i-lucide-trash-2"
            color="error"
            :aria-label="`Delete ${menu.name}`"
            class="shrink-0 !text-red-500 dark:!text-red-400 hover:!bg-red-50 dark:hover:!bg-red-950/20"
            @click.prevent="deleteId = menu.id"
          />
        </div>
      </NuxtLink>
    </div>

    <!-- Create modal -->
    <UModal v-model:open="showCreate" :title="copyFrom ? 'Duplicate menu' : 'New menu'">
      <template #body>
        <div class="space-y-4">
          <p v-if="copyFrom" class="text-sm text-muted">
            The new menu starts with a copy of every link in "{{ copyFrom.name }}". Changing one won't change the other.
          </p>
          <UFormField label="Menu name">
            <UInput v-model="newName" placeholder="e.g. Main Navigation" autofocus @keyup.enter="createMenu" />
          </UFormField>
          <UFormField label="Location" hint="Where this menu appears on your site">
            <USelect
              v-model="newLocationModel"
              :items="locationOptions"
              placeholder="No location assigned"
            />
          </UFormField>
          <UFormField label="Language" hint="Make a menu for one language, e.g. from the site's own">
            <USelect v-model="newLocale" :items="localeOptions" />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <UButton variant="outline" @click="showCreate = false">Cancel</UButton>
        <UButton :loading="creating" :disabled="!newName.trim()" @click="createMenu">{{ copyFrom ? 'Duplicate' : 'Create menu' }}</UButton>
      </template>
    </UModal>

    <!-- Delete confirmation -->
    <UModal v-model:open="isDeleteOpen" title="Delete menu?">
      <template #body>
        <div class="space-y-4">
          <p class="text-sm text-gray-500 dark:text-gray-400">
            Are you sure you want to permanently delete this menu? Navigation links within it will be removed.
          </p>
          <div class="p-3 bg-red-50 dark:bg-red-950/20 border border-red-100 dark:border-red-900/30 rounded-lg flex items-start gap-2.5">
            <UIcon name="i-lucide-alert-triangle" class="w-5 h-5 text-red-600 dark:text-red-400 shrink-0 mt-0.5" />
            <div>
              <p class="text-xs font-semibold text-red-800 dark:text-red-300">Warning: This action cannot be undone.</p>
              <p class="text-[11px] text-red-700/80 dark:text-red-400/80 mt-0.5">Once deleted, you will not be able to recover this menu or any of its items.</p>
            </div>
          </div>
          <UFormField label="Type 'DELETE' to confirm:">
            <UInput v-model="deleteConfirmInput" placeholder="DELETE" class="w-full font-mono uppercase" />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <UButton variant="outline" color="neutral" @click="isDeleteOpen = false">Cancel</UButton>
        <UButton
          variant="solid"
          class="!bg-red-600 hover:!bg-red-700 !text-white font-semibold shadow-sm transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          :loading="deleting"
          :disabled="deleteConfirmInput !== 'DELETE'"
          @click="doDelete"
        >
          Delete permanently
        </UButton>
      </template>
    </UModal>
  </AdminPage>
</template>

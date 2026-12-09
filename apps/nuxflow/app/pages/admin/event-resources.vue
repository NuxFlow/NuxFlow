<script setup lang="ts">
import type { EventResource, EventResourceKind } from '#shared/lib/event-resources'
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Teachers and rooms' })

// Admin → Teachers and rooms (event_resources). Picked on each event in the editor; a room's
// places cap the event's, and two live classes can't share a room at the same time.

const { data, error, refresh, pending } = useFetch<{ resources: EventResource[] }>('/_nuxflow/event-resources', { server: false })
const { run, isRunning } = useAdminAction()

const teachers = computed(() => data.value?.resources.filter(r => r.kind === 'teacher') ?? [])
const rooms = computed(() => data.value?.resources.filter(r => r.kind === 'room') ?? [])

const formOpen = ref(false)
const editing = ref<EventResource | null>(null)
const formKind = ref<EventResourceKind>('teacher')
const emptyForm = () => ({ name: '', description: '', imageUrl: '', capacity: null as number | null, sortOrder: 0 })
const form = reactive(emptyForm())
const pickImage = ref(false)

function add(kind: EventResourceKind) {
  editing.value = null
  formKind.value = kind
  Object.assign(form, emptyForm())
  formOpen.value = true
}

function edit(r: EventResource) {
  editing.value = r
  formKind.value = r.kind
  Object.assign(form, { name: r.name, description: r.description ?? '', imageUrl: r.imageUrl ?? '', capacity: r.capacity, sortOrder: r.sortOrder })
  formOpen.value = true
}

function post(body: Record<string, unknown>) {
  return $fetch<unknown>('/_nuxflow/event-resources', { method: 'POST', body })
}

async function save() {
  const fields = {
    name: form.name,
    description: form.description.trim() || null,
    imageUrl: form.imageUrl || null,
    capacity: formKind.value === 'room' && form.capacity ? form.capacity : null,
    sortOrder: form.sortOrder || 0,
  }
  await run(async () => {
    await post(editing.value ? { action: 'update', id: editing.value.id, ...fields } : { action: 'create', kind: formKind.value, ...fields })
    formOpen.value = false
    await refresh()
  }, { successTitle: 'Saved', errorTitle: 'Couldn\'t save it', key: 'save' })
}

async function setHidden(r: EventResource, hidden: boolean) {
  await run(async () => {
    await post({ action: 'update', id: r.id, isActive: !hidden })
    await refresh()
  }, { successTitle: hidden ? 'Hidden' : 'Shown again', errorTitle: 'Couldn\'t change it', key: `hide:${r.id}` })
}

const deleteTarget = ref<EventResource | null>(null)
const deleteOpen = computed({ get: () => Boolean(deleteTarget.value), set: (v) => { if (!v) deleteTarget.value = null } })
async function confirmDelete() {
  const target = deleteTarget.value
  if (!target) return
  await run(async () => {
    await post({ action: 'delete', id: target.id })
    deleteTarget.value = null
    await refresh()
  }, { successTitle: 'Deleted', errorTitle: 'Couldn\'t delete it', key: 'delete' })
}

const usedText = (r: EventResource) => (r.usedBy === 1 ? 'On 1 event' : `On ${r.usedBy} events`)
</script>

<template>
  <AdminPage
    title="Teachers and rooms"
    description="Who teaches each class and where. Pick them on an event under Event details. A room's places cap the class's, and two classes can't be in one room at the same time."
    width="default"
  >
    <UAlert v-if="error" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(error, 'Could not load teachers and rooms')" />

    <div v-for="section in [{ kind: 'teacher' as const, title: 'Teachers', list: teachers, empty: 'No teachers yet.' }, { kind: 'room' as const, title: 'Rooms', list: rooms, empty: 'No rooms yet.' }]" :key="section.kind" class="space-y-3">
      <div class="flex items-center justify-between">
        <h2 class="font-semibold">{{ section.title }}</h2>
        <UButton size="sm" icon="i-lucide-plus" :data-testid="`add-${section.kind}`" @click="add(section.kind)">Add {{ section.kind }}</UButton>
      </div>
      <p v-if="!pending && section.list.length === 0" class="text-sm text-gray-500 dark:text-gray-400">{{ section.empty }}</p>
      <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <UCard v-for="r in section.list" :key="r.id" :data-testid="`resource-${r.id}`">
          <div class="flex items-start gap-3">
            <img v-if="r.imageUrl" :src="r.imageUrl" alt="" class="w-12 h-12 rounded-full object-cover flex-shrink-0">
            <div class="min-w-0 flex-1">
              <div class="flex items-start justify-between gap-2">
                <p class="font-semibold truncate">{{ r.name }}</p>
                <UBadge v-if="!r.isActive" color="neutral" variant="soft" size="xs">Hidden</UBadge>
              </div>
              <p v-if="r.kind === 'room'" class="text-sm text-gray-500 dark:text-gray-400">{{ r.capacity ? `${r.capacity} places` : 'No place limit' }}</p>
              <p class="text-xs text-gray-400">{{ usedText(r) }}</p>
            </div>
          </div>
          <p v-if="r.description" class="text-sm text-gray-500 dark:text-gray-400 mt-2 line-clamp-3 whitespace-pre-line">{{ r.description }}</p>
          <div class="flex flex-wrap gap-2 mt-3">
            <UButton size="xs" variant="outline" color="neutral" @click="edit(r)">Edit</UButton>
            <UButton size="xs" variant="outline" color="neutral" :loading="isRunning(`hide:${r.id}`)" @click="setHidden(r, r.isActive)">{{ r.isActive ? 'Hide' : 'Show' }}</UButton>
            <UButton size="xs" variant="ghost" color="error" @click="deleteTarget = r">Delete</UButton>
          </div>
        </UCard>
      </div>
    </div>

    <UModal v-model:open="formOpen" :title="editing ? `Edit ${formKind}` : `Add a ${formKind}`">
      <template #body>
        <form id="resource-form" class="space-y-3" @submit.prevent="save">
          <UFormField label="Name" required><UInput v-model="form.name" required maxlength="120" class="w-full" data-testid="resource-name" /></UFormField>
          <UFormField :label="formKind === 'teacher' ? 'About them' : 'Description'" :hint="formKind === 'teacher' ? 'Shown on their classes\' pages' : undefined">
            <UTextarea v-model="form.description" maxlength="2000" :rows="3" class="w-full" />
          </UFormField>
          <UFormField v-if="formKind === 'room'" label="Places" hint="Blank: no limit" description="A class in this room never offers more places than this.">
            <UInput v-model.number="form.capacity" type="number" min="1" max="100000" class="w-32" data-testid="resource-capacity" />
          </UFormField>
          <UFormField v-if="formKind === 'teacher'" label="Photo">
            <div class="flex items-center gap-3">
              <img v-if="form.imageUrl" :src="form.imageUrl" alt="" class="w-12 h-12 rounded-full object-cover">
              <UButton size="xs" variant="outline" color="neutral" @click="pickImage = true">{{ form.imageUrl ? 'Change' : 'Choose' }}</UButton>
              <UButton v-if="form.imageUrl" size="xs" variant="ghost" color="neutral" @click="form.imageUrl = ''">Remove</UButton>
            </div>
          </UFormField>
          <UFormField label="Order" hint="Lower comes first"><UInput v-model.number="form.sortOrder" type="number" min="0" max="10000" class="w-24" /></UFormField>
        </form>
      </template>
      <template #footer>
        <UButton variant="outline" color="neutral" @click="formOpen = false">Cancel</UButton>
        <UButton type="submit" form="resource-form" :loading="isRunning('save')" data-testid="resource-save">Save</UButton>
      </template>
    </UModal>

    <UModal v-model:open="pickImage" title="Choose a photo">
      <template #body>
        <EditorMediaPicker @select="(f: { url: string }) => { form.imageUrl = f.url; pickImage = false }" />
      </template>
    </UModal>

    <UModal v-model:open="deleteOpen" :title="`Delete ${deleteTarget?.name ?? ''}?`" :description="deleteTarget?.usedBy ? `It comes off the ${deleteTarget.usedBy === 1 ? 'event' : `${deleteTarget.usedBy} events`} that have it. Bookings aren't touched. To keep it on those but stop picking it, hide it instead.` : 'Bookings aren\'t touched.'">
      <template #footer>
        <UButton variant="outline" color="neutral" @click="deleteOpen = false">Keep</UButton>
        <UButton color="error" :loading="isRunning('delete')" @click="confirmDelete">Delete</UButton>
      </template>
    </UModal>
  </AdminPage>
</template>

<script setup lang="ts">
// The team's note on this item (content-editor audit F13): shown here only, never on the
// site. Saved on its own (PATCH { internalNote }), so it doesn't touch the page or its
// version, and works while the page itself is read-only for an author awaiting review.
interface InternalNote { text: string; byName: string | null; at: string }

const props = defineProps<{ itemId: string; note: InternalNote | null; canNote: boolean }>()
const emit = defineEmits<{ saved: [note: InternalNote | null] }>()

const { run, isRunning } = useAdminAction()
const editing = ref(false)
const text = ref('')

function startEditing() {
  text.value = props.note?.text ?? ''
  editing.value = true
}

async function save(value: string | null) {
  const url: string = `/api/v1/content/${props.itemId}`
  const res = await run(() => $fetch<{ internalNote: InternalNote | null }>(url, { method: 'PATCH', body: { internalNote: value } }), {
    key: 'note',
    successTitle: value?.trim() ? 'Note saved' : 'Note removed',
    errorTitle: 'Couldn\'t save the note',
  })
  if (!res) return
  editing.value = false
  emit('saved', res.internalNote)
}
</script>

<template>
  <UCard v-if="note || canNote" data-testid="internal-note">
    <template #header>
      <div class="flex items-center justify-between gap-2">
        <p class="text-sm font-semibold">Team note</p>
        <UButton v-if="canNote && !editing" size="xs" variant="ghost" :icon="note ? 'i-lucide-pencil' : 'i-lucide-plus'" @click="startEditing">
          {{ note ? 'Edit' : 'Add a note' }}
        </UButton>
      </div>
    </template>
    <div v-if="editing" class="space-y-2">
      <UTextarea v-model="text" :rows="4" autoresize class="w-full" placeholder="Please check the prices before this goes live" aria-label="Team note" :maxlength="4000" />
      <div class="flex items-center gap-2">
        <UButton size="xs" :loading="isRunning('note')" @click="save(text)">Save note</UButton>
        <UButton size="xs" variant="ghost" color="neutral" @click="editing = false">Cancel</UButton>
        <UButton v-if="note" size="xs" variant="ghost" color="error" class="ml-auto" :loading="isRunning('note')" @click="save(null)">Remove</UButton>
      </div>
    </div>
    <template v-else-if="note">
      <p class="text-sm text-gray-800 dark:text-gray-200 whitespace-pre-line" data-testid="internal-note-text">{{ note.text }}</p>
      <p class="text-xs text-gray-500 mt-2">{{ note.byName ?? 'Someone' }}, {{ formatLocalDateTime(note.at) }}</p>
    </template>
    <p v-else class="text-xs text-gray-500">For your team only: it's never shown on the site.</p>
  </UCard>
</template>

<script setup lang="ts">
const props = defineProps<{
  modelValue: { status: string; scheduledAt?: string }
  saving?: boolean
  /** The site's time zone, which the date here is in. */
  timeZone?: string
  /** The item can't be changed by this person (someone else's, or already published). */
  readonly?: boolean
}>()
const emit = defineEmits<{
  'update:modelValue': [value: { status: string; scheduledAt?: string }]
  save: []
  publish: []
}>()

// Publishing, scheduling and archiving are for editors and admins. An author writes drafts
// and sends them for review (AUTHOR_SETTABLE_STATUSES on the server).
const { can } = useSiteRole()
const canPublish = computed(() => can('editor'))

const ALL_STATUSES = [
  { label: 'Draft', value: 'draft' },
  { label: 'Review', value: 'review' },
  { label: 'Published', value: 'published' },
  { label: 'Scheduled', value: 'scheduled' },
  { label: 'Archived', value: 'archived' },
]
const statusOptions = computed(() => canPublish.value
  ? ALL_STATUSES
  : ALL_STATUSES.filter(s => s.value === 'draft' || s.value === 'review' || s.value === props.modelValue.status))

// Drafts can carry a planned date too: it places them on the calendar, and nothing is
// published until the status is Scheduled.
const showsDate = computed(() => ['draft', 'review', 'scheduled'].includes(props.modelValue.status))

function submitForReview() {
  emit('update:modelValue', { ...props.modelValue, status: 'review' })
  emit('save')
}
</script>

<template>
  <UCard>
    <template #header>
      <p class="text-sm font-semibold">Publish</p>
    </template>
    <div class="space-y-3">
      <UFormField label="Status">
        <USelect
          :model-value="modelValue.status"
          :items="statusOptions"
          :disabled="readonly"
          @update:model-value="(val) => $emit('update:modelValue', { ...modelValue, status: val as string })"
        />
      </UFormField>

      <UFormField
        v-if="showsDate"
        :label="modelValue.status === 'scheduled' ? 'Publish on' : 'Planned date (optional)'"
        :help="timeZone ? `Time zone: ${timeZone}` : undefined"
      >
        <UInput
          type="datetime-local"
          :model-value="modelValue.scheduledAt"
          :disabled="readonly"
          @update:model-value="(val) => $emit('update:modelValue', { ...modelValue, scheduledAt: (val as string) || undefined })"
        />
      </UFormField>

      <div v-if="!readonly" class="flex gap-2">
        <UButton variant="outline" class="flex-1" :loading="saving" @click="$emit('save')">
          {{ modelValue.status === 'draft' ? 'Save draft' : 'Save' }}
        </UButton>
        <UButton v-if="canPublish" class="flex-1" :loading="saving" @click="$emit('publish')">
          {{ modelValue.status === 'scheduled' ? 'Schedule' : 'Publish' }}
        </UButton>
        <UButton v-else-if="modelValue.status !== 'review'" class="flex-1" :loading="saving" @click="submitForReview">
          Submit for review
        </UButton>
      </div>
      <p v-if="!canPublish && modelValue.status === 'review'" class="text-xs text-gray-500">Waiting for an editor to review and publish it.</p>
    </div>
  </UCard>
</template>

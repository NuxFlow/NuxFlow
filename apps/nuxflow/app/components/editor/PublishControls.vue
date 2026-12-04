<script setup lang="ts">
export interface PublishModel {
  status: string
  scheduledAt?: string
  publishedAt?: string
  authorId?: string
}

const props = defineProps<{
  modelValue: PublishModel
  authors?: { id: string; name: string }[]
  saving?: boolean
  /** The site's time zone, which the dates here are in. */
  timeZone?: string
  /** The item can't be changed by this person (someone else's, or already published). */
  readonly?: boolean
  /** The status as stored; unset for a new item. A different choice waits for Save/Publish. */
  savedStatus?: string
}>()
const emit = defineEmits<{
  'update:modelValue': [value: PublishModel]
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

// Autosave never changes the status, so say what a changed choice is waiting for.
const statusChangePending = computed(() => Boolean(props.savedStatus) && props.modelValue.status !== props.savedStatus)
const savedStatusLabel = computed(() => ALL_STATUSES.find(s => s.value === props.savedStatus)?.label ?? props.savedStatus)

const authorOptions = computed(() => (props.authors ?? []).map(a => ({ label: a.name, value: a.id })))

// Drafts can carry a planned date too: it places them on the calendar, and nothing is
// published until the status is Scheduled.
const showsScheduledDate = computed(() => ['draft', 'review', 'scheduled'].includes(props.modelValue.status))
// Publish date is shown on published/archived items, or whenever already set (for backdating).
const showsPublishDate = computed(() => props.modelValue.status === 'published' || props.modelValue.status === 'archived' || Boolean(props.modelValue.publishedAt))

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
        <p v-if="statusChangePending && !readonly" class="mt-1 text-xs text-amber-600 dark:text-amber-400" data-testid="status-change-pending">
          Still {{ savedStatusLabel }} until you press Save.
        </p>
      </UFormField>

      <UFormField
        v-if="showsScheduledDate"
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

      <UFormField
        v-if="showsPublishDate"
        label="Publish date"
        :help="timeZone ? `Backdate or adjust publish time (${timeZone})` : 'Backdate or adjust publish time'"
      >
        <UInput
          type="datetime-local"
          :model-value="modelValue.publishedAt"
          :disabled="readonly || !canPublish"
          @update:model-value="(val) => $emit('update:modelValue', { ...modelValue, publishedAt: (val as string) || undefined })"
        />
      </UFormField>

      <UFormField v-if="canPublish && authorOptions.length > 0" label="Author">
        <USelect
          :model-value="modelValue.authorId"
          :items="authorOptions"
          :disabled="readonly"
          class="w-full"
          @update:model-value="(val) => $emit('update:modelValue', { ...modelValue, authorId: (val as string) || undefined })"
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

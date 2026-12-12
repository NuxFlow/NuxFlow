<script setup lang="ts">
import { zonedToUtc } from '@nuxflow/canvas/events'

export interface PublishModel {
  status: string
  scheduledAt?: string
  /** Take down on (site wall clock): the item is archived once this passes. */
  unpublishAt?: string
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
  /** A live page's changes that aren't on the site yet (content-drafts.ts); null when none. */
  workingCopy?: { updatedAt: string; authorName: string | null } | null
  discarding?: boolean
  /** Why the last save didn't go through, shown next to the buttons (QA GAP-004). */
  error?: string
}>()
const emit = defineEmits<{
  'update:modelValue': [value: PublishModel]
  save: []
  publish: []
  discard: []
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

// A "Publish on" time that has already passed publishes at the next minute's run, so say so
// rather than let it go live by surprise. The clock starts after mount (no SSR mismatch).
const now = ref(0)
let clock: ReturnType<typeof setInterval> | undefined
onMounted(() => {
  now.value = Date.now()
  clock = setInterval(() => { now.value = Date.now() }, 30_000)
})
onBeforeUnmount(() => clearInterval(clock))
const scheduleHasPassed = computed(() => {
  if (!now.value || props.modelValue.status !== 'scheduled' || !props.modelValue.scheduledAt) return false
  const utc = zonedToUtc(props.modelValue.scheduledAt, props.timeZone || 'UTC')
  return Boolean(utc) && Date.parse(utc!) <= now.value
})
// Publish date is shown on published/archived items, or whenever already set (for backdating).
// A take-down date only means something for an item that is, or will be, live.
const showsTakeDown = computed(() => props.modelValue.status === 'published' || props.modelValue.status === 'scheduled')
const showsPublishDate = computed(() => props.modelValue.status === 'published' || props.modelValue.status === 'archived' || Boolean(props.modelValue.publishedAt))

// A live page that stays live: saves go to a working copy and Update puts them on the site.
const editingLive = computed(() => props.savedStatus === 'published' && props.modelValue.status === 'published')
const workingCopySavedAt = computed(() => {
  if (!props.workingCopy) return ''
  const when = formatLocalDateTime(props.workingCopy.updatedAt)
  return props.workingCopy.authorName ? `${when} by ${props.workingCopy.authorName}` : when
})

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
        <p v-if="scheduleHasPassed && !readonly" class="mt-1 text-xs text-amber-700 dark:text-amber-400" data-testid="schedule-passed">
          This time has passed, so it will publish within a minute of saving.
        </p>
      </UFormField>

      <UFormField
        v-if="showsTakeDown"
        label="Take down on (optional)"
        :help="timeZone ? `It is archived at this time (${timeZone}).` : 'It is archived at this time.'"
      >
        <div class="flex items-center gap-1">
          <UInput
            type="datetime-local"
            class="flex-1"
            aria-label="Take down on"
            data-testid="unpublish-at"
            :model-value="modelValue.unpublishAt"
            :disabled="readonly || !canPublish"
            @update:model-value="(val) => $emit('update:modelValue', { ...modelValue, unpublishAt: (val as string) || undefined })"
          />
          <UButton
            v-if="modelValue.unpublishAt && !readonly && canPublish"
            variant="ghost"
            color="neutral"
            size="xs"
            icon="i-lucide-x"
            aria-label="Remove the take-down date"
            @click="$emit('update:modelValue', { ...modelValue, unpublishAt: undefined })"
          />
        </div>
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

      <div v-if="editingLive && !readonly" class="rounded-md bg-gray-50 dark:bg-gray-800/60 px-3 py-2 text-xs text-gray-600 dark:text-gray-300" data-testid="live-page-note">
        <template v-if="workingCopy">
          <p class="font-medium text-amber-700 dark:text-amber-400">Changes not live yet</p>
          <p class="mt-0.5">Saved {{ workingCopySavedAt }}. Visitors see the page as it was until you press Update.</p>
        </template>
        <p v-else>This page is live. Your changes are saved as you go, but visitors only see them when you press Update.</p>
      </div>

      <p v-if="error && !readonly" role="alert" class="text-xs text-red-600 dark:text-red-400" data-testid="publish-error">{{ error }}</p>
      <div v-if="!readonly" class="flex gap-2">
        <UButton variant="outline" class="flex-1" :loading="saving" @click="$emit('save')">
          {{ modelValue.status === 'draft' ? 'Save draft' : 'Save' }}
        </UButton>
        <UButton v-if="canPublish" class="flex-1" :loading="saving" data-testid="publish-button" @click="$emit('publish')">
          {{ modelValue.status === 'scheduled' ? 'Schedule' : (editingLive ? 'Update' : 'Publish') }}
        </UButton>
        <UButton v-else-if="modelValue.status !== 'review'" class="flex-1" :loading="saving" @click="submitForReview">
          Submit for review
        </UButton>
      </div>
      <UButton
        v-if="editingLive && workingCopy && !readonly"
        variant="ghost"
        color="error"
        size="sm"
        icon="i-lucide-undo-2"
        :loading="discarding"
        data-testid="discard-changes"
        @click="$emit('discard')"
      >
        Discard changes
      </UButton>
      <p v-if="!canPublish && modelValue.status === 'review'" class="text-xs text-gray-500">Waiting for an editor to review and publish it.</p>
    </div>
  </UCard>
</template>

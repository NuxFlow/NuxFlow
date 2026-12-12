<script setup lang="ts">
// "Change one date" for a repeating event: a different time, place, teacher or room on one
// date of the series. Saved with the event (`eventRecurrence.overrides`); people booked on
// that date are emailed about the change when it's saved.
import { addDays, occurrencesBetween, todayIn, zonedToUtc, type EventDateChange, type EventRecurrence } from '@nuxflow/canvas/events'

const rule = defineModel<EventRecurrence>('rule', { required: true })

const props = defineProps<{
  /** The first date's start and end, as typed in the editor (site wall clock). */
  startAt: string
  endAt: string
  allDay: boolean
  timeZone: string
  teacherItems: Array<{ label: string; value: string }>
  roomItems: Array<{ label: string; value: string }>
}>()

// Select values: "as usual" leaves the field out of the change, '' means none that day.
const SAME = '__same'
// The parent's "None" item (EditorEventSettingsPanel's NO_RESOURCE): USelect drops an item whose value is ''.
const NONE = '__none'

const changes = computed(() => Object.entries(rule.value.overrides ?? {}).sort(([a], [b]) => a.localeCompare(b)))

// The next dates that aren't changed yet, to pick from.
const upcomingDates = computed(() => {
  const toStored = (local: string) => (props.allDay ? `${local.slice(0, 10)}T00:00:00.000Z` : zonedToUtc(local, props.timeZone))
  const start = props.startAt ? toStored(props.startAt) : null
  if (!start) return []
  const today = todayIn(props.timeZone)
  const times = { eventStartAt: start, eventEndAt: props.endAt ? toStored(props.endAt) : null, eventAllDay: props.allDay }
  const plain = { ...rule.value, overrides: undefined }
  return occurrencesBetween(times, plain, props.timeZone, today, addDays(today, 366), 40)
    .map(o => o.date)
    .filter(d => !rule.value.overrides?.[d])
})

const editing = ref<string | null>(null)
const draft = reactive({ startTime: '', endTime: '', location: '', teacher: SAME, room: SAME })
const pickDate = ref('')

function open(date: string) {
  const change = rule.value.overrides?.[date] ?? {}
  editing.value = date
  draft.startTime = change.startTime ?? ''
  draft.endTime = change.endTime ?? ''
  draft.location = change.location ?? ''
  draft.teacher = change.teacherId === undefined ? SAME : change.teacherId ?? NONE
  draft.room = change.roomId === undefined ? SAME : change.roomId ?? NONE
}

watch(pickDate, (date) => {
  if (date) open(date)
})

function setOverrides(next: Record<string, EventDateChange>) {
  rule.value = { ...rule.value, overrides: Object.keys(next).length ? next : undefined }
}

function apply() {
  if (!editing.value) return
  const change: EventDateChange = {}
  if (!props.allDay && draft.startTime) change.startTime = draft.startTime
  if (!props.allDay && draft.endTime) change.endTime = draft.endTime
  if (draft.location.trim()) change.location = draft.location.trim()
  if (draft.teacher !== SAME) change.teacherId = draft.teacher && draft.teacher !== NONE ? draft.teacher : null
  if (draft.room !== SAME) change.roomId = draft.room && draft.room !== NONE ? draft.room : null
  const date = editing.value
  const next = withoutDate(date)
  if (Object.keys(change).length) next[date] = change
  setOverrides(next)
  close()
}

function withoutDate(date: string): Record<string, EventDateChange> {
  return Object.fromEntries(Object.entries(rule.value.overrides ?? {}).filter(([d]) => d !== date))
}

function undo(date: string) {
  setOverrides(withoutDate(date))
  if (editing.value === date) close()
}

function close() {
  editing.value = null
  pickDate.value = ''
}

const withSame = (items: Array<{ label: string; value: string }>) => [
  { label: 'As usual', value: SAME },
  ...items.map(i => (i.value === NONE ? { label: 'None that day', value: NONE } : i)),
]
const teacherChoices = computed(() => withSame(props.teacherItems))
const roomChoices = computed(() => withSame(props.roomItems))
const nameOf = (items: Array<{ label: string; value: string }>, id: string | null | undefined) =>
  id ? items.find(i => i.value === id)?.label ?? 'a removed one' : 'none'

function describe(change: EventDateChange): string {
  const parts: string[] = []
  if (change.startTime || change.endTime) parts.push(`${change.startTime ?? 'usual start'}–${change.endTime ?? 'usual end'}`)
  if (change.location) parts.push(`at ${change.location}`)
  if (change.teacherId !== undefined) parts.push(`teacher: ${nameOf(props.teacherItems, change.teacherId)}`)
  if (change.roomId !== undefined) parts.push(`room: ${nameOf(props.roomItems, change.roomId)}`)
  return parts.join(', ')
}
</script>

<template>
  <div class="space-y-2" data-testid="event-date-changes">
    <p class="text-xs text-gray-400">Changed dates (people booked on one are emailed when you save):</p>
    <ul v-if="changes.length" class="space-y-1">
      <li v-for="[date, change] in changes" :key="date" class="flex items-center gap-1 text-xs">
        <span class="font-medium">{{ date }}</span>
        <span class="flex-1 truncate text-gray-500">{{ describe(change) }}</span>
        <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-pencil" :aria-label="`Edit ${date}`" @click="open(date)" />
        <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-undo-2" :aria-label="`Undo the change to ${date}`" @click="undo(date)" />
      </li>
    </ul>
    <USelect
      v-if="!editing && upcomingDates.length"
      v-model="pickDate"
      :items="upcomingDates.map(d => ({ label: d, value: d }))"
      placeholder="Change one date…"
      class="w-full text-sm"
      data-testid="event-date-change-pick"
    />
    <div v-if="editing" class="space-y-2 rounded-md border border-gray-200 p-2 dark:border-gray-700">
      <p class="text-xs font-medium">{{ editing }}</p>
      <div v-if="!allDay" class="flex gap-2">
        <UFormField label="Starts" class="text-xs">
          <UInput v-model="draft.startTime" type="time" class="text-sm" data-testid="date-change-start" />
        </UFormField>
        <UFormField label="Ends" class="text-xs">
          <UInput v-model="draft.endTime" type="time" class="text-sm" />
        </UFormField>
      </div>
      <UFormField label="Location" hint="Blank: as usual" class="text-xs">
        <UInput v-model="draft.location" class="text-sm" />
      </UFormField>
      <UFormField v-if="teacherItems.length > 1" label="Teacher" class="text-xs">
        <USelect v-model="draft.teacher" :items="teacherChoices" class="w-full text-sm" />
      </UFormField>
      <UFormField v-if="roomItems.length > 1" label="Room" class="text-xs">
        <USelect v-model="draft.room" :items="roomChoices" class="w-full text-sm" />
      </UFormField>
      <div class="flex gap-2">
        <UButton size="xs" data-testid="date-change-apply" @click="apply">Apply</UButton>
        <UButton size="xs" variant="ghost" color="neutral" @click="close">Cancel</UButton>
      </div>
    </div>
  </div>
</template>

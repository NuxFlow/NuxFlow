<script setup lang="ts">
import type { AdminFormsResponse } from '#shared/lib/form-types'
// Event Details sidebar card for the `event` content type, extracted from
// content/[id].vue for consistency with its other already-extracted sidebar sections
// (PublishControls, SeoPanel, TermPicker, RevisionHistory, MediaPicker, TranslateModal).
import { describeRecurrence, type EventRecurrence } from '@nuxflow/canvas/events'
import type { EventResource } from '#shared/lib/event-resources'
import { MAX_REMINDER_HOURS, reminderHoursText, reminderTiming } from '#shared/lib/booking-reminders'

const eventStartAt = defineModel<string>('eventStartAt', { required: true })
const eventEndAt = defineModel<string>('eventEndAt', { required: true })
const eventAllDay = defineModel<boolean>('eventAllDay', { required: true })
const eventLocation = defineModel<string>('eventLocation', { required: true })
const eventUrl = defineModel<string>('eventUrl', { required: true })
const eventRsvpEnabled = defineModel<boolean>('eventRsvpEnabled', { required: true })
const eventRsvpCapacity = defineModel<number | null>('eventRsvpCapacity', { required: true })
const eventRsvpClosesAt = defineModel<string>('eventRsvpClosesAt', { required: true })
const eventRecurrence = defineModel<EventRecurrence | null>('eventRecurrence', { required: true })
const eventPrice = defineModel<number | null>('eventPrice', { required: true })
const eventCurrency = defineModel<string>('eventCurrency', { required: true })
const eventCancelHours = defineModel<number | null>('eventCancelHours', { required: true })
const eventPassesAllowed = defineModel<boolean>('eventPassesAllowed', { required: true })
// Sessions a class pass pays per place; null = 1.
const eventPassCredits = defineModel<number | null>('eventPassCredits', { required: true })
// Admin → Teachers and rooms. NO_RESOURCE in the pickers means none (USelect drops an item whose value is '').
const NO_RESOURCE = '__none'
const eventTeacherId = defineModel<string | null>('eventTeacherId', { required: true })
const eventRoomId = defineModel<string | null>('eventRoomId', { required: true })
const { data: resourceData } = useFetch<{ resources: EventResource[] }>('/_nuxflow/event-resources', { server: false, key: 'event-resources' })
/** Visible ones, plus a hidden one this event already has (so it still shows). */
function resourceItems(kind: 'teacher' | 'room', current: string | null) {
  const list = (resourceData.value?.resources ?? []).filter(r => r.kind === kind && (r.isActive || r.id === current))
  return [{ label: 'None', value: NO_RESOURCE }, ...list.map(r => ({ label: r.kind === 'room' && r.capacity ? `${r.name} (${r.capacity} places)` : r.name, value: r.id }))]
}
const teacherItems = computed(() => resourceItems('teacher', eventTeacherId.value))
const roomItems = computed(() => resourceItems('room', eventRoomId.value))
const teacherModel = computed({ get: () => eventTeacherId.value ?? NO_RESOURCE, set: (v: string) => { eventTeacherId.value = v && v !== NO_RESOURCE ? v : null } })
const roomModel = computed({ get: () => eventRoomId.value ?? NO_RESOURCE, set: (v: string) => { eventRoomId.value = v && v !== NO_RESOURCE ? v : null } })
const hasResources = computed(() => (resourceData.value?.resources.length ?? 0) > 0 || Boolean(eventTeacherId.value || eventRoomId.value))
// Bookings close this many hours before each date; null = when it starts.
const eventRsvpCloseHours = defineModel<number | null>('eventRsvpCloseHours', { required: true })
// Reminder emails, hours before each date: null first = 24, 0 = none; null second = none.
const eventReminderHours = defineModel<number | null>('eventReminderHours', { required: true })
const eventSecondReminderHours = defineModel<number | null>('eventSecondReminderHours', { required: true })
// Going ahead, postponed or cancelled: shown on the page, in listings and to Google.
const eventStatus = defineModel<'scheduled' | 'postponed' | 'cancelled'>('eventStatus', { required: true })
const STATUS_OPTIONS = [
  { label: 'Going ahead', value: 'scheduled' },
  { label: 'Postponed (new date to follow)', value: 'postponed' },
  { label: 'Cancelled', value: 'cancelled' },
]
// A Form Builder form people fill in before their booking goes through (a waiver, a health
// questionnaire) — server/utils/booking-intake.ts. Kept in the item's settings.
const intakeFormId = defineModel<string>('intakeFormId', { required: true })

defineProps<{
  /** The site's time zone, which the times here are in. */
  timeZone: string
  /** Absent until the event has been saved for the first time. */
  itemId?: string
  /** A translation shares its original's RSVP settings and list. */
  isTranslation?: boolean
}>()

// All-day events are plain dates; the time comes back at a sensible default when it's
// switched off again.
watch(eventAllDay, (allDay) => {
  if (allDay) {
    eventStartAt.value = eventStartAt.value.slice(0, 10)
    eventEndAt.value = eventEndAt.value.slice(0, 10)
  }
  else {
    if (eventStartAt.value.length === 10) eventStartAt.value = `${eventStartAt.value}T09:00`
    if (eventEndAt.value.length === 10) eventEndAt.value = `${eventEndAt.value}T17:00`
  }
})

// ── Intake form ─────────────────────────────────────────────────────────────
// Listing forms needs the editor role; an author sees the choice already made, if any.
const NO_FORM = 'none'
// The select can't hold an empty value, so "none" stands in for no form.
const intakeChoice = computed({
  get: () => intakeFormId.value || NO_FORM,
  set: (v: string) => { intakeFormId.value = v === NO_FORM ? '' : v },
})
const formOptions = ref<Array<{ label: string; value: string }>>([])
onMounted(async () => {
  try {
    const res = await $fetch<AdminFormsResponse>('/api/v1/forms')
    formOptions.value = [
      { label: 'None', value: NO_FORM },
      ...res.forms.filter(f => f.status === 'active').map(f => ({ label: f.name, value: f.id })),
    ]
  }
  catch {
    formOptions.value = []
  }
})

// ── Repeating ─────────────────────────────────────────────────────────────

const WEEKDAYS = [
  { value: 1, label: 'Mon' }, { value: 2, label: 'Tue' }, { value: 3, label: 'Wed' }, { value: 4, label: 'Thu' },
  { value: 5, label: 'Fri' }, { value: 6, label: 'Sat' }, { value: 0, label: 'Sun' },
]
const REPEAT_OPTIONS = [
  { label: 'Does not repeat', value: 'none' },
  { label: 'Daily', value: 'daily' },
  { label: 'Weekly', value: 'weekly' },
  { label: 'Monthly', value: 'monthly' },
]
const UNITS = { daily: 'days', weekly: 'weeks', monthly: 'months' } as const

const startWeekday = () => {
  const day = eventStartAt.value.slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00.000Z`).getUTCDay() : 1
}

const repeat = computed({
  get: () => eventRecurrence.value?.freq ?? 'none',
  set: (value: string) => {
    if (value === 'none') {
      eventRecurrence.value = null
      return
    }
    const freq = value as EventRecurrence['freq']
    eventRecurrence.value = {
      ...eventRecurrence.value,
      freq,
      interval: eventRecurrence.value?.interval ?? 1,
      weekdays: freq === 'weekly' ? (eventRecurrence.value?.weekdays?.length ? eventRecurrence.value.weekdays : [startWeekday()]) : undefined,
    }
  },
})

function setRule(patch: Partial<EventRecurrence>) {
  if (eventRecurrence.value) eventRecurrence.value = { ...eventRecurrence.value, ...patch }
}

function toggleWeekday(day: number) {
  const current = eventRecurrence.value?.weekdays ?? []
  const next = current.includes(day) ? current.filter(d => d !== day) : [...current, day]
  // A weekly rule with no days means nothing, so the last one stays.
  if (next.length) setRule({ weekdays: next })
}

const untilText = computed({
  get: () => eventRecurrence.value?.until ?? '',
  set: (value: string) => setRule({ until: value || null }),
})

const intervalText = computed({
  get: () => String(eventRecurrence.value?.interval ?? 1),
  set: (value: string | number) => {
    const n = Number(value)
    setRule({ interval: Number.isInteger(n) && n >= 1 && n <= 52 ? n : 1 })
  },
})

const skippedDates = computed(() => eventRecurrence.value?.skip ?? [])

// Puts a called-off date back in the series (saved with the event). Bookings cancelled
// when it was called off stay cancelled; people book that date again.
function restoreDate(date: string) {
  const skip = skippedDates.value.filter(d => d !== date)
  setRule({ skip: skip.length ? skip : undefined })
}
const summary = computed(() => (eventRecurrence.value ? describeRecurrence(eventRecurrence.value) : ''))

// ── Paid places ───────────────────────────────────────────────────────────

const priceText = computed({
  get: () => (eventPrice.value == null ? '' : String(eventPrice.value)),
  set: (value: string | number) => {
    const n = Number(value)
    eventPrice.value = String(value).trim() === '' || !Number.isFinite(n) || n < 0 ? null : n
  },
})

const cancelHoursText = computed({
  get: () => (eventCancelHours.value == null ? '' : String(eventCancelHours.value)),
  set: (value: string | number) => {
    const n = Number(value)
    eventCancelHours.value = String(value).trim() === '' || !Number.isInteger(n) || n < 0 ? null : n
  },
})

const passCreditsText = computed({
  get: () => (eventPassCredits.value && eventPassCredits.value > 1 ? String(eventPassCredits.value) : ''),
  set: (value: string | number) => {
    const n = Number(value)
    eventPassCredits.value = String(value).trim() === '' || !Number.isInteger(n) || n <= 1 ? null : Math.min(n, 100)
  },
})

const closeHoursText = computed({
  get: () => (eventRsvpCloseHours.value ? String(eventRsvpCloseHours.value) : ''),
  set: (value: string | number) => {
    const n = Number(value)
    eventRsvpCloseHours.value = String(value).trim() === '' || !Number.isInteger(n) || n <= 0 ? null : Math.min(n, 720)
  },
})

const reminderText = computed({
  get: () => (eventReminderHours.value == null ? '' : String(eventReminderHours.value)),
  set: (value: string | number) => {
    const n = Number(value)
    eventReminderHours.value = String(value).trim() === '' || !Number.isInteger(n) || n < 0 ? null : Math.min(n, MAX_REMINDER_HOURS)
  },
})

const secondReminderText = computed({
  get: () => (eventSecondReminderHours.value ? String(eventSecondReminderHours.value) : ''),
  set: (value: string | number) => {
    const n = Number(value)
    eventSecondReminderHours.value = String(value).trim() === '' || !Number.isInteger(n) || n <= 0 ? null : Math.min(n, MAX_REMINDER_HOURS)
  },
})

// What will actually be sent, in words, and whether the second is the wrong way round.
const reminderSummary = computed(() => {
  const t = reminderTiming(eventReminderHours.value, eventSecondReminderHours.value)
  const parts = [t.first, t.second].filter(h => h > 0).map(h => `${reminderHoursText(h)} before`)
  return parts.length ? `Reminder emails: ${parts.join(' and ')}.` : 'No reminder emails.'
})
const secondReminderProblem = computed(() => Boolean(eventSecondReminderHours.value) && reminderTiming(eventReminderHours.value, eventSecondReminderHours.value).second === 0)

const capacityText = computed({
  get: () => (eventRsvpCapacity.value == null ? '' : String(eventRsvpCapacity.value)),
  set: (value: string | number) => {
    const n = Number(value)
    eventRsvpCapacity.value = String(value).trim() === '' || !Number.isInteger(n) || n < 1 ? null : n
  },
})
</script>

<template>
  <UCard class="text-sm">
    <p class="font-medium mb-3">Event Details</p>
    <div class="space-y-3">
      <div class="flex items-center gap-2">
        <USwitch
          id="event-all-day"
          v-model="eventAllDay"
        />
        <label for="event-all-day" class="text-xs text-gray-500 dark:text-gray-400 select-none cursor-pointer">All Day Event</label>
      </div>
      <UFormField :label="eventAllDay ? 'First day' : 'Start Date & Time'" class="text-xs">
        <UInput
          v-model="eventStartAt"
          :type="eventAllDay ? 'date' : 'datetime-local'"
          class="text-sm"
        />
      </UFormField>
      <UFormField :label="eventAllDay ? 'Last day (optional)' : 'End Date & Time (optional)'" class="text-xs">
        <UInput
          v-model="eventEndAt"
          :type="eventAllDay ? 'date' : 'datetime-local'"
          :min="eventStartAt || undefined"
          class="text-sm"
        />
      </UFormField>
      <p v-if="!eventAllDay" class="text-xs text-gray-400">
        Times are in {{ timeZone }}, the site's time zone (Settings → General).
      </p>
      <div v-if="!isTranslation">
        <UFormField label="Status" class="text-xs">
          <USelect v-model="eventStatus" :items="STATUS_OPTIONS" class="w-full text-sm" />
        </UFormField>
        <p v-if="eventStatus !== 'scheduled'" class="mt-1 text-xs text-amber-700 dark:text-amber-400">
          Shown on the page, in calendars and to Google, and new bookings stop. Nobody is emailed or refunded: to do that, use <strong>Cancel event</strong> on the attendee list.
        </p>
      </div>
      <div v-if="!isTranslation" class="space-y-2">
        <UFormField label="Repeat" class="text-xs">
          <USelect v-model="repeat" :items="REPEAT_OPTIONS" class="w-full text-sm" />
        </UFormField>
        <template v-if="eventRecurrence">
          <UFormField :label="`Every how many ${UNITS[eventRecurrence.freq]}`" class="text-xs">
            <UInput v-model="intervalText" type="number" min="1" max="52" class="w-20 text-sm" />
          </UFormField>
          <div v-if="eventRecurrence.freq === 'weekly'" class="flex flex-wrap gap-1" role="group" aria-label="Days of the week">
            <UButton
              v-for="day in WEEKDAYS"
              :key="day.value"
              size="xs"
              :variant="eventRecurrence.weekdays?.includes(day.value) ? 'solid' : 'outline'"
              :color="eventRecurrence.weekdays?.includes(day.value) ? 'primary' : 'neutral'"
              :aria-pressed="eventRecurrence.weekdays?.includes(day.value)"
              @click="toggleWeekday(day.value)"
            >
              {{ day.label }}
            </UButton>
          </div>
          <UFormField label="Last date (optional)" class="text-xs">
            <UInput v-model="untilText" type="date" class="text-sm" />
          </UFormField>
          <p class="text-xs text-gray-400">{{ summary }}, starting from the date above. Each date has its own places and its own list.</p>
          <div v-if="skippedDates.length" class="space-y-1">
            <p class="text-xs text-gray-400">Cancelled dates (bookings for them were cancelled; put one back and people can book it again):</p>
            <div class="flex flex-wrap gap-1">
              <UButton
                v-for="date in skippedDates"
                :key="date"
                size="xs"
                variant="outline"
                color="neutral"
                icon="i-lucide-undo-2"
                :aria-label="`Put ${date} back`"
                @click="restoreDate(date)"
              >
                {{ date }}
              </UButton>
            </div>
          </div>
          <EditorEventDateChanges
            v-model:rule="eventRecurrence"
            :start-at="eventStartAt"
            :end-at="eventEndAt"
            :all-day="eventAllDay"
            :time-zone="timeZone"
            :teacher-items="teacherItems"
            :room-items="roomItems"
          />
        </template>
      </div>
      <UFormField label="Location / Venue" class="text-xs">
        <UInput
          v-model="eventLocation"
          placeholder="e.g. Online, Paris Office..."
          class="text-sm"
        />
      </UFormField>
      <template v-if="hasResources">
        <UFormField label="Teacher" class="text-xs">
          <USelect v-model="teacherModel" :items="teacherItems" class="w-full text-sm" data-testid="event-teacher" />
        </UFormField>
        <UFormField label="Room" class="text-xs" description="Its places cap this event's. Two live classes can't be in one room at once.">
          <USelect v-model="roomModel" :items="roomItems" class="w-full text-sm" data-testid="event-room" />
        </UFormField>
      </template>
      <p v-else class="text-xs text-gray-500 dark:text-gray-400">
        Add teachers and rooms in <NuxtLink to="/admin/event-resources" class="underline">Teachers and rooms</NuxtLink> to pick them here.
      </p>
      <UFormField label="Event Link / Registration URL" class="text-xs">
        <UInput
          v-model="eventUrl"
          placeholder="https://..."
          class="text-sm"
        />
      </UFormField>

      <div class="border-t border-gray-100 dark:border-gray-800 pt-3 space-y-3">
        <p v-if="isTranslation" class="text-xs text-gray-400">RSVPs are managed on the original event, and all languages share one list.</p>
        <div v-else class="flex items-center gap-2">
          <USwitch
            id="event-rsvp"
            v-model="eventRsvpEnabled"
          />
          <label for="event-rsvp" class="text-xs text-gray-500 dark:text-gray-400 select-none cursor-pointer">Let visitors RSVP on this page</label>
        </div>
        <template v-if="eventRsvpEnabled && !isTranslation">
          <UFormField label="Places available" hint="Blank for unlimited" class="text-xs">
            <UInput
              v-model="capacityText"
              type="number"
              min="1"
              placeholder="Unlimited"
              class="text-sm"
            />
          </UFormField>
          <UFormField v-if="!eventRecurrence" label="RSVPs close (optional)" hint="Otherwise when it starts" class="text-xs">
            <UInput
              v-model="eventRsvpClosesAt"
              type="datetime-local"
              class="text-sm"
            />
          </UFormField>
          <UFormField label="Bookings close (hours before)" :hint="eventRecurrence ? 'For each date' : 'Blank: when it starts'" class="text-xs">
            <UInput v-model="closeHoursText" type="number" min="0" max="720" placeholder="When it starts" class="text-sm" />
          </UFormField>
          <p class="text-xs text-gray-400">When it's full, people join a waitlist and move up if someone cancels.</p>
          <div class="grid grid-cols-2 gap-2">
            <UFormField label="Reminder (hours before)" hint="0: none" class="text-xs">
              <UInput v-model="reminderText" type="number" min="0" :max="MAX_REMINDER_HOURS" placeholder="24" class="text-sm" data-testid="event-reminder-hours" />
            </UFormField>
            <UFormField label="Second reminder" hint="Optional" class="text-xs" :error="secondReminderProblem ? 'Must be fewer hours than the first' : undefined">
              <UInput v-model="secondReminderText" type="number" min="0" :max="MAX_REMINDER_HOURS" placeholder="None" class="text-sm" data-testid="event-second-reminder-hours" />
            </UFormField>
          </div>
          <p class="text-xs text-gray-400">{{ reminderSummary }}</p>
          <UFormField
            v-if="formOptions.length > 1"
            label="Form to fill in when booking"
            hint="Optional"
            description="A waiver or questionnaire people must answer before their booking goes through. Answers go to that form's Submissions."
            class="text-xs"
          >
            <USelect v-model="intakeChoice" :items="formOptions" class="w-full text-sm" />
          </UFormField>
          <div class="grid grid-cols-[1fr_5rem] gap-2">
            <UFormField label="Price per place" hint="Blank for free" class="text-xs">
              <UInput v-model="priceText" type="number" min="0" step="0.01" placeholder="Free" class="text-sm" />
            </UFormField>
            <UFormField label="Currency" class="text-xs">
              <UInput v-model="eventCurrency" maxlength="3" class="text-sm uppercase" />
            </UFormField>
          </div>
          <template v-if="eventPrice">
            <UFormField label="Refund if cancelled this many hours before" hint="Blank: any time before it starts" class="text-xs">
              <UInput v-model="cancelHoursText" type="number" min="0" placeholder="Until it starts" class="text-sm" />
            </UFormField>
            <div class="flex items-center gap-2">
              <USwitch id="event-passes" v-model="eventPassesAllowed" />
              <label for="event-passes" class="text-xs text-gray-500 dark:text-gray-400 select-none cursor-pointer">Can be booked with a class pass</label>
            </div>
            <UFormField
              v-if="eventPassesAllowed"
              label="Sessions per place"
              hint="Blank: 1"
              description="How many sessions a pass uses for one place, for a longer class or workshop. Which passes can be used depends on this event's tags (Class passes → Only for)."
              class="text-xs"
            >
              <UInput v-model="passCreditsText" type="number" min="1" max="100" placeholder="1" class="w-20 text-sm" data-testid="event-pass-credits" />
            </UFormField>
            <p class="text-xs text-gray-400">Card payments go through Stripe (Settings → Payments). Cancelling someone's place yourself always refunds them.</p>
          </template>
        </template>
        <UButton
          v-if="itemId"
          :to="`/admin/events/${itemId}`"
          variant="outline"
          color="neutral"
          size="xs"
          icon="i-lucide-users"
        >
          View attendees
        </UButton>
      </div>
    </div>
  </UCard>
</template>

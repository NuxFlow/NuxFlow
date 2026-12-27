<script setup lang="ts">
import { MAX_REMINDER_HOURS } from '#shared/lib/booking-reminders'
import type { SiteSettingsResponse } from '#shared/lib/site-settings-types'
import { parseBusinessInfo } from '@nuxflow/canvas/business'
import { FOLLOW_UP_MAX_HOURS, FOLLOW_UP_MESSAGE_MAX, WEEKDAYS, emptyWeek, parseAppointmentSettings, type BlockedTime, type DayOff, type TimeRange, type Weekday } from '#shared/lib/appointments'

// Settings → Appointments: when one-to-one appointments can be booked (Appointment block,
// server/utils/appointments.ts). One JSON setting, `appointments.settings`, saved on its own —
// a PATCH /api/v1/settings carrying only that key, checked by normalizeAppointmentSetting() —
// never by the shared Settings save.

const KEY = 'appointments.settings'
const DAY_NAMES: Record<Weekday, string> = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' }

interface DayState { open: boolean; slots: TimeRange[] }

const { run, isRunning } = useAdminAction()
const { data, error, refresh } = await useFetch<SiteSettingsResponse>('/api/v1/settings')

const useOpeningHours = ref(true)
const days = reactive(Object.fromEntries(WEEKDAYS.map(d => [d, { open: false, slots: [] as TimeRange[] }])) as Record<Weekday, DayState>)
const daysOff = ref<Array<Required<DayOff>>>([])
const blockedTimes = ref<Array<Required<BlockedTime>>>([])
const maxPerDay = ref(0)
const reminderHours = ref(24)
const secondReminderHours = ref(0)
const followUp = reactive({ enabled: false, hoursAfter: 2, message: '', reviewUrl: '' })

watch(() => data.value?.settings[KEY], (value) => {
  const s = parseAppointmentSettings(value)
  useOpeningHours.value = s.useOpeningHours
  for (const d of WEEKDAYS) {
    const slots = s.hours[d]
    days[d] = { open: slots.length > 0, slots: slots.length ? slots.map(r => ({ ...r })) : [{ open: '09:00', close: '17:00' }] }
  }
  daysOff.value = s.daysOff.map(d => ({ from: d.from, to: d.to, note: d.note ?? '' }))
  blockedTimes.value = s.blockedTimes.map(b => ({ date: b.date, start: b.start, end: b.end, note: b.note ?? '' }))
  maxPerDay.value = s.maxPerDay
  reminderHours.value = s.reminderHours
  secondReminderHours.value = s.secondReminderHours
  Object.assign(followUp, s.followUp)
}, { immediate: true })

// Switching to own hours with none set yet starts from the Business opening hours, not a
// week of closed days (QA GAP-018). Slots that run past midnight are left out — an
// appointment day ends at midnight.
function onOpeningHoursSwitch(on: boolean) {
  if (on || WEEKDAYS.some(d => days[d].open)) return
  const info = parseBusinessInfo(data.value?.settings['business.profile'])
  if (!info) return
  for (const d of WEEKDAYS) {
    const slots = info.hours[d].filter(r => r.close > r.open || r.close === '24:00').map(r => ({ open: r.open, close: r.close === '24:00' ? '23:59' : r.close }))
    if (slots.length) days[d] = { open: true, slots }
  }
}

function copyToWeekdays() {
  for (const d of ['tue', 'wed', 'thu', 'fri'] as const) days[d] = { open: days.mon.open, slots: days.mon.slots.map(r => ({ ...r })) }
}

function addDayOff() {
  const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
  daysOff.value.push({ from: date, to: date, note: '' })
}

function addBlockedTime() {
  const date = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10)
  blockedTimes.value.push({ date, start: '12:00', end: '13:00', note: '' })
}

async function save() {
  const hours = emptyWeek()
  for (const d of WEEKDAYS) hours[d] = days[d].open ? days[d].slots.map(r => ({ ...r })) : []
  const body = {
    useOpeningHours: useOpeningHours.value,
    hours,
    daysOff: daysOff.value.filter(d => d.from).map(d => ({ from: d.from, to: d.to || d.from, ...(d.note.trim() ? { note: d.note.trim() } : {}) })),
    blockedTimes: blockedTimes.value
      .filter(b => b.date && b.start && b.end)
      .map(b => ({ date: b.date, start: b.start, end: b.end, ...(b.note.trim() ? { note: b.note.trim() } : {}) })),
    maxPerDay: Math.max(0, Math.min(50, Math.round(Number(maxPerDay.value) || 0))),
    reminderHours: Math.max(0, Math.round(Number(reminderHours.value) || 0)),
    secondReminderHours: Math.max(0, Math.round(Number(secondReminderHours.value) || 0)),
    followUp: {
      enabled: followUp.enabled,
      hoursAfter: Math.max(1, Math.min(FOLLOW_UP_MAX_HOURS, Math.round(Number(followUp.hoursAfter) || 2))),
      message: followUp.message.trim(),
      reviewUrl: followUp.reviewUrl.trim(),
    },
  }
  await run(async () => {
    await $fetch<Record<string, unknown>>('/api/v1/settings', { method: 'PATCH', body: { settings: { [KEY]: body } } })
    await refresh()
  }, { successTitle: 'Appointment settings saved', errorTitle: 'Couldn\'t save the appointment settings', key: 'save' })
}
</script>

<template>
  <div class="space-y-6">
    <p v-if="error" class="text-sm text-red-500">{{ getErrorMessage(error, 'Could not load the settings') }}</p>

    <UCard>
      <template #header>
        <p class="text-sm font-semibold text-gray-900 dark:text-white">When people can book</p>
        <p class="mt-1 text-xs text-gray-500">For the Book an Appointment block. Each block sets its own length, price and notice; these are the hours they share, in your site's time zone. Two appointments never overlap.</p>
      </template>
      <div class="flex items-center gap-3">
        <USwitch v-model="useOpeningHours" aria-label="Use my opening hours" @update:model-value="onOpeningHoursSwitch" />
        <span class="text-sm">Use my opening hours (Settings → Business), including holiday hours</span>
      </div>

      <div v-if="!useOpeningHours" class="mt-4 divide-y divide-gray-100 dark:divide-gray-800">
        <div v-for="d in WEEKDAYS" :key="d" class="flex flex-wrap items-start gap-3 py-3">
          <div class="flex w-40 items-center gap-2 pt-1.5">
            <USwitch v-model="days[d].open" :aria-label="`Appointments on ${DAY_NAMES[d]}`" />
            <span class="text-sm font-medium">{{ DAY_NAMES[d] }}</span>
          </div>
          <div v-if="days[d].open" class="flex-1 space-y-2">
            <div v-for="(slot, i) in days[d].slots" :key="i" class="flex items-center gap-2">
              <UInput v-model="slot.open" type="time" size="sm" :aria-label="`${DAY_NAMES[d]} from`" />
              <span class="text-gray-400">–</span>
              <UInput v-model="slot.close" type="time" size="sm" :aria-label="`${DAY_NAMES[d]} until`" />
              <UButton v-if="days[d].slots.length > 1" size="xs" variant="ghost" color="neutral" icon="i-lucide-x" :aria-label="`Remove these ${DAY_NAMES[d]} hours`" @click="days[d].slots.splice(i, 1)" />
            </div>
            <div class="flex gap-2">
              <UButton v-if="days[d].slots.length < 4" size="xs" variant="ghost" icon="i-lucide-plus" @click="days[d].slots.push({ open: days[d].slots.at(-1)?.close ?? '09:00', close: '17:00' })">Add hours</UButton>
              <UButton v-if="d === 'mon'" size="xs" variant="ghost" icon="i-lucide-copy" @click="copyToWeekdays">Copy to Tuesday–Friday</UButton>
            </div>
          </div>
          <span v-else class="pt-1.5 text-sm text-gray-400">No appointments</span>
        </div>
      </div>

      <div class="mt-4 flex flex-wrap items-center gap-3 border-t border-gray-100 pt-4 dark:border-gray-800">
        <label for="appointments-max-per-day" class="text-sm">At most</label>
        <UInput id="appointments-max-per-day" v-model.number="maxPerDay" type="number" :min="0" :max="50" size="sm" class="w-20" />
        <span class="text-sm">appointments a day</span>
        <span class="w-full text-xs text-gray-500">Every service together, booked online. 0 means no limit. Bookings you add yourself can go over it.</span>
      </div>

      <div class="mt-4 space-y-2 border-t border-gray-100 pt-4 dark:border-gray-800">
        <p class="text-sm font-medium">Reminder emails</p>
        <div class="flex flex-wrap items-center gap-3">
          <label for="appointments-reminder" class="text-sm">First reminder</label>
          <UInput id="appointments-reminder" v-model.number="reminderHours" type="number" :min="0" :max="MAX_REMINDER_HOURS" size="sm" class="w-20" />
          <span class="text-sm">hours before</span>
          <label for="appointments-second-reminder" class="text-sm sm:ml-4">Second reminder</label>
          <UInput id="appointments-second-reminder" v-model.number="secondReminderHours" type="number" :min="0" :max="MAX_REMINDER_HOURS" size="sm" class="w-20" />
          <span class="text-sm">hours before</span>
        </div>
        <p class="text-xs text-gray-500">0 means no reminder. The second must be closer to the start than the first (for example 24 and 2). Reminders go out within the hour, and aren't sent to someone who booked only shortly before.</p>
      </div>
    </UCard>

    <UCard>
      <template #header>
        <p class="text-sm font-semibold text-gray-900 dark:text-white">Follow-up email</p>
        <p class="mt-1 text-xs text-gray-500">A thank-you sent to each person after their appointment, with a link to leave a review or to book again. Not sent for cancelled appointments. People can say no to it when they book, and every one has a link to stop them.</p>
      </template>
      <div class="space-y-4">
        <div class="flex items-center gap-3">
          <USwitch v-model="followUp.enabled" aria-label="Send a follow-up email" data-testid="follow-up-enabled" />
          <span class="text-sm">Send a follow-up email</span>
        </div>
        <template v-if="followUp.enabled">
          <div class="flex flex-wrap items-center gap-3">
            <UInput id="follow-up-hours" v-model.number="followUp.hoursAfter" type="number" :min="1" :max="FOLLOW_UP_MAX_HOURS" size="sm" class="w-20" />
            <label for="follow-up-hours" class="text-sm">hours after the appointment ends</label>
          </div>
          <UFormField label="Message" :hint="`${followUp.message.length}/${FOLLOW_UP_MESSAGE_MAX}`" description="Leave empty for a short thank-you. A blank line starts a new paragraph.">
            <UTextarea v-model="followUp.message" :rows="4" :maxlength="FOLLOW_UP_MESSAGE_MAX" class="w-full" placeholder="Thank you for coming in today. We hope you enjoyed it." />
          </UFormField>
          <UFormField label="Review link" hint="Optional" description="Your Google, Trustpilot or other review page. Without one, the email's button says Book again.">
            <UInput v-model="followUp.reviewUrl" type="url" class="w-full" placeholder="https://g.page/r/…/review" />
          </UFormField>
        </template>
      </div>
    </UCard>

    <UCard>
      <template #header>
        <p class="text-sm font-semibold text-gray-900 dark:text-white">Days off</p>
        <p class="mt-1 text-xs text-gray-500">Holidays, training days: no appointments from the first day to the last. Appointments already booked aren't touched.</p>
      </template>
      <div class="space-y-3">
        <div v-for="(d, i) in daysOff" :key="i" class="flex flex-wrap items-center gap-3 rounded-lg border border-gray-200 dark:border-gray-800 p-3">
          <UInput v-model="d.from" type="date" size="sm" aria-label="First day off" />
          <span class="text-gray-400">to</span>
          <UInput v-model="d.to" type="date" size="sm" :min="d.from" aria-label="Last day off" />
          <UInput v-model="d.note" size="sm" placeholder="Note, e.g. Holiday" class="min-w-40 flex-1" aria-label="Note" />
          <UButton size="xs" variant="ghost" color="error" icon="i-lucide-trash-2" aria-label="Remove these days off" @click="daysOff.splice(i, 1)" />
        </div>
        <UButton size="sm" variant="outline" icon="i-lucide-plus" @click="addDayOff">Add days off</UButton>
      </div>
    </UCard>

    <UCard>
      <template #header>
        <p class="text-sm font-semibold text-gray-900 dark:text-white">Blocked hours</p>
        <p class="mt-1 text-xs text-gray-500">Block out a few hours on a specific date without closing the whole day (e.g. a dentist visit or lunch break).</p>
      </template>
      <div class="space-y-3">
        <div v-for="(b, i) in blockedTimes" :key="i" class="flex flex-wrap items-center gap-3 rounded-lg border border-gray-200 dark:border-gray-800 p-3">
          <UInput v-model="b.date" type="date" size="sm" aria-label="Date to block" />
          <UInput v-model="b.start" type="time" size="sm" aria-label="Block from" />
          <span class="text-gray-400">to</span>
          <UInput v-model="b.end" type="time" size="sm" aria-label="Block until" />
          <UInput v-model="b.note" size="sm" placeholder="Note, e.g. Dentist" class="min-w-40 flex-1" aria-label="Note" />
          <UButton size="xs" variant="ghost" color="error" icon="i-lucide-trash-2" aria-label="Remove blocked hours" @click="blockedTimes.splice(i, 1)" />
        </div>
        <UButton size="sm" variant="outline" icon="i-lucide-plus" @click="addBlockedTime">Block hours</UButton>
      </div>
    </UCard>

    <div class="flex justify-end">
      <UButton :loading="isRunning('save')" @click="save">Save appointment settings</UButton>
    </div>
  </div>
</template>

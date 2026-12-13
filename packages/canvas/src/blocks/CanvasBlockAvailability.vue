<script setup lang="ts">
import { computed, inject, onMounted, ref } from 'vue'
import type { SpacingValue } from '../types'
import { spacingToCss } from '../utils/spacing'
import { AVAILABILITY_MONTHS_AHEAD, availabilityMonths, isNightBooked } from '../utils/availability-calendar'
import { useCanvasHost, type CanvasAvailability } from '../host'
import { canvasApiKey } from '../editor/canvasApi'
import { blockIdKey } from '../utils/block-context'
import { nightsBetween, parseStayEnquiry, stayProblem } from '../utils/stay-enquiry'

// Theme hooks: .canvas-availability, .canvas-availability-month, .canvas-availability-day,
// [data-booked], [data-past], [data-selected], .canvas-availability-legend,
// .canvas-availability-pick, .canvas-availability-enquiry.
// A holiday let's calendar: the coming months with booked nights crossed out. The nights come
// from the page's Availability panel in the editor (Airbnb / Booking.com calendars it follows,
// plus dates added by hand), fetched in the browser because the page itself is cached.
// With enquiries on, a visitor clicks their arrival then departure day and sends an enquiry
// (CanvasHost.availabilityEnquiry): nothing is booked or held, the owner replies by email.

const props = withDefaults(defineProps<{
  title?: string
  intro?: string
  months?: number | string
  weekStart?: string
  bgColor?: string
  textColor?: string
  bookedColor?: string
  enquiries?: boolean | string
  minNights?: number | string
  maxGuests?: number | string
  padding?: SpacingValue
}>(), {
  title: 'Availability',
  intro: '',
  months: 6,
  weekStart: 'monday',
  bgColor: '',
  textColor: '',
  bookedColor: '',
  enquiries: false,
  minNights: 1,
  maxGuests: 6,
  padding: undefined,
})

const host = useCanvasHost()
const inEditor = inject(canvasApiKey, null) !== null
const data = ref<CanvasAvailability | null>(null)
const failed = ref(false)
const blockId = inject(blockIdKey, '')

function todayLocal(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// Loaded in the browser only, on purpose: booked nights change with every calendar sync,
// mean nothing to search engines, and the grid uses the visitor's own language.
onMounted(async () => {
  if (inEditor || !host.availability) {
    data.value = { today: todayLocal(), booked: [] }
    return
  }
  try {
    const path = window.location.pathname.replace(/^\/+|\/+$/g, '')
    data.value = await host.availability(path)
  }
  catch {
    failed.value = true
  }
})

const monthCount = computed(() => Math.max(1, Math.min(12, Number(props.months) || 6)))
const firstDay = computed<0 | 1>(() => (props.weekStart === 'sunday' ? 0 : 1))
// Earlier/later months (QA GAP-018: a fixed grid of N months). Never before this month,
// never past what the server keeps booked nights for.
const monthStart = ref(0)
const lastStart = computed(() => Math.max(0, AVAILABILITY_MONTHS_AHEAD - monthCount.value))
const grid = computed(() => data.value ? availabilityMonths(data.value.today, monthCount.value, data.value.booked, firstDay.value, monthStart.value) : [])
function moveMonths(step: number) {
  monthStart.value = Math.max(0, Math.min(lastStart.value, monthStart.value + step * monthCount.value))
}

const locale = typeof navigator !== 'undefined' ? navigator.language : 'en-GB'
const monthName = (year: number, month: number) => new Date(Date.UTC(year, month, 1)).toLocaleDateString(locale, { month: 'long', year: 'numeric', timeZone: 'UTC' })
const dayLabel = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString(locale, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
const weekdays = computed(() => Array.from({ length: 7 }, (_, i) => {
  // 2023-01-01 was a Sunday.
  const d = new Date(Date.UTC(2023, 0, 1 + ((i + firstDay.value) % 7)))
  return d.toLocaleDateString(locale, { weekday: 'narrow', timeZone: 'UTC' })
}))

const containerStyle = computed(() => ({
  backgroundColor: props.bgColor || undefined,
  color: props.textColor || undefined,
  padding: spacingToCss(props.padding, '48px 24px'),
}))
const bookedStyle = computed(() => (props.bookedColor ? { backgroundColor: props.bookedColor } : undefined))

// ── Picking dates for an enquiry ─────────────────────────────────────────────
const stay = computed(() => parseStayEnquiry(props))
const canPick = computed(() => stay.value.enabled && !inEditor && !failed.value && Boolean(host.availabilityEnquiry) && Boolean(blockId))
const arrive = ref('')
const leave = ref('')
const pickError = ref('')
const pickNote = ref('')
const sent = ref(false)

// Checked against every booked night, not just the months on screen: a stay can start on one
// page of months and end on the next.
const isFreeNight = (date: string) => Boolean(data.value) && date >= data.value!.today && !isNightBooked(date, data.value!.booked)
/** Every night from arrival up to (not including) `date` is free. */
function freeUntil(date: string): boolean {
  if (!arrive.value || date <= arrive.value || !data.value) return false
  return !data.value.booked.some(r => r.start < date && r.end > arrive.value)
}

function canClick(date: string): boolean {
  if (!canPick.value || sent.value) return false
  if (arrive.value && !leave.value && freeUntil(date)) return true
  return isFreeNight(date)
}

function pick(date: string) {
  if (!canClick(date)) return
  pickError.value = ''
  pickNote.value = ''
  if (arrive.value && !leave.value && freeUntil(date)) {
    const problem = stayProblem(arrive.value, date, data.value!.today, stay.value, data.value!.booked)
    if (problem) {
      pickError.value = problem
      return
    }
    leave.value = date
    return
  }
  // A leave day past booked nights can't end this stay, so it starts a new one — and says so,
  // rather than silently changing the arrival (QA GAP-018).
  if (arrive.value && !leave.value && date > arrive.value) {
    pickNote.value = `There are booked nights before ${shortDate(date)}, so that's your new arrival day.`
  }
  arrive.value = date
  leave.value = ''
}

function clearPick() {
  arrive.value = ''
  leave.value = ''
  pickError.value = ''
  pickNote.value = ''
}

const inStay = (date: string) => Boolean(arrive.value) && (date === arrive.value || (Boolean(leave.value) && date > arrive.value && date <= leave.value))
const nights = computed(() => (arrive.value && leave.value ? nightsBetween(arrive.value, leave.value) : 0))
const shortDate = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })
const datesText = computed(() => (arrive.value && leave.value ? `${shortDate(arrive.value)} to ${shortDate(leave.value)}` : ''))
const pickHint = computed(() => {
  if (!arrive.value) return 'Choose your arrival day on the calendar to send an enquiry.'
  if (!leave.value) return `Arriving ${shortDate(arrive.value)}. Now choose the day you leave${stay.value.minNights > 1 ? ` (at least ${stay.value.minNights} nights)` : ''}.`
  return ''
})

function dayState(d: { date: string; booked: boolean; past: boolean; today: boolean }): string {
  return `${dayLabel(d.date)}${d.today ? ' (today)' : ''}: ${d.past ? 'past' : d.booked ? 'booked' : 'available'}${inStay(d.date) ? (d.date === arrive.value ? ', your arrival' : d.date === leave.value ? ', your departure' : ', selected') : ''}`
}
</script>

<template>
  <section class="canvas-availability" :style="containerStyle">
    <div class="mx-auto max-w-5xl">
      <h2 v-if="title" class="mb-2 text-center text-3xl font-bold">{{ title }}</h2>
      <p v-if="intro" class="mb-6 text-center opacity-80 whitespace-pre-line">{{ intro }}</p>

      <p v-if="inEditor" class="mb-4 text-center text-sm opacity-60">
        Booked nights come from this page's Availability panel (in the sidebar) and show on the published page.
      </p>
      <p v-if="failed" class="text-center text-sm opacity-60">The calendar couldn't be loaded. Please get in touch to check dates.</p>

      <div v-if="grid.length && lastStart > 0" class="canvas-availability-nav mb-4 flex items-center justify-between gap-2 text-sm">
        <button type="button" class="rounded px-2 py-1 underline-offset-2 hover:underline disabled:opacity-30 disabled:no-underline" :disabled="monthStart === 0" data-testid="availability-earlier" @click="moveMonths(-1)">‹ Earlier</button>
        <button type="button" class="rounded px-2 py-1 underline-offset-2 hover:underline disabled:opacity-30 disabled:no-underline" :disabled="monthStart >= lastStart" data-testid="availability-later" @click="moveMonths(1)">Later ›</button>
      </div>
      <div v-if="grid.length" class="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        <div v-for="m in grid" :key="m.key" class="canvas-availability-month">
          <h3 class="mb-2 text-center font-semibold">{{ monthName(m.year, m.month) }}</h3>
          <div class="grid grid-cols-7 gap-1 text-center text-xs">
            <span v-for="(w, i) in weekdays" :key="`w${i}`" class="py-1 font-medium opacity-60" aria-hidden="true">{{ w }}</span>
            <span v-for="n in m.offset" :key="`b${n}`" aria-hidden="true" />
            <component
              :is="canClick(d.date) ? 'button' : 'span'"
              v-for="d in m.days"
              :key="d.date"
              :type="canClick(d.date) ? 'button' : undefined"
              class="canvas-availability-day rounded py-1.5"
              :class="[
                inStay(d.date) ? 'bg-primary-500 font-semibold text-white' : d.past ? 'opacity-30' : d.booked ? 'bg-gray-300/70 line-through opacity-70 dark:bg-gray-600/70' : 'bg-emerald-500/10',
                canClick(d.date) ? 'cursor-pointer hover:ring-2 hover:ring-current/40 focus-visible:ring-2 focus-visible:ring-current/60 focus-visible:outline-none' : '',
                d.today ? 'font-bold ring-2 ring-inset ring-current/60' : '',
              ]"
              :style="d.booked && !d.past && !inStay(d.date) ? bookedStyle : undefined"
              :data-date="d.date"
              :data-booked="d.booked ? '' : undefined"
              :data-past="d.past ? '' : undefined"
              :data-today="d.today ? '' : undefined"
              :data-selected="inStay(d.date) ? '' : undefined"
              :aria-label="dayState(d)"
              :aria-pressed="canClick(d.date) ? inStay(d.date) : undefined"
              @click="pick(d.date)"
            >{{ d.day }}</component>
          </div>
        </div>
      </div>

      <p v-if="grid.length" class="canvas-availability-legend mt-6 flex flex-wrap items-center justify-center gap-4 text-sm opacity-80">
        <span class="inline-flex items-center gap-2"><span class="inline-block h-4 w-4 rounded bg-emerald-500/10 ring-1 ring-current/20" aria-hidden="true" />Available</span>
        <span class="inline-flex items-center gap-2"><span class="inline-block h-4 w-4 rounded bg-gray-300/70 dark:bg-gray-600/70" :style="bookedStyle" aria-hidden="true" />Booked</span>
        <span class="inline-flex items-center gap-2"><span class="inline-block h-4 w-4 rounded ring-2 ring-inset ring-current/60" aria-hidden="true" />Today</span>
      </p>

      <p v-if="inEditor && stay.enabled" class="mt-4 text-center text-sm opacity-60">
        On the published page visitors pick their dates here and send an enquiry. It arrives in your Inbox; nothing is booked.
      </p>
      <div v-if="canPick && !sent && !(arrive && leave)" class="canvas-availability-pick mt-6 text-center text-sm" aria-live="polite">
        <p>{{ pickHint }}</p>
        <p v-if="pickNote" class="mt-1 opacity-80" data-testid="availability-pick-note">{{ pickNote }}</p>
        <p v-if="pickError" class="mt-1 text-red-600 dark:text-red-400" role="alert">{{ pickError }}</p>
        <button v-if="arrive" type="button" class="mt-1 underline opacity-80" @click="clearPick">Start again</button>
      </div>
      <component
        :is="host.availabilityEnquiry"
        v-if="canPick && arrive && leave"
        :block="blockId"
        :arrive="arrive"
        :leave="leave"
        :nights="nights"
        :max-guests="stay.maxGuests"
        :dates-text="datesText"
        @cancel="clearPick"
        @sent="sent = true"
      />
    </div>
  </section>
</template>

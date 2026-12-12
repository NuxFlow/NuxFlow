<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import type { SpacingValue } from '../types'
import { safeHref } from '../utils/sanitize-html'
import { spacingToCss } from '../utils/spacing'
import { addDays, eventDays, formatEventWhen, eventDay, todayIn, utcToZoned } from '../utils/event-dates'
import { useCanvasHost, type CanvasEventItem, type CanvasEventList } from '../host'
import { useBlockData } from '../composables/useBlockData'
import { useSiteLocale } from '../composables/useSiteLocale'
import { formatAmount } from '../utils/money-format'

const props = withDefaults(defineProps<{
  title?: string
  description?: string
  displayMode?: 'list' | 'month' | 'week'
  weekStartsOn?: 'monday' | 'sunday'
  /** A taxonomy whose terms become category filter buttons across all views. */
  filterTaxonomy?: string
  /** Lets visitors pick one teacher or one room, from those the shown events have. */
  filterResources?: boolean
  /** List view only: what's coming up, or what has finished. */
  timeframe?: 'upcoming' | 'past'
  limit?: number
  showSubscribe?: boolean
  bgColor?: string
  textColor?: string
  padding?: SpacingValue
}>(), {
  title: 'Upcoming Events',
  description: 'Join us at our upcoming meetups, webinars, and workshops.',
  displayMode: 'list',
  weekStartsOn: 'monday',
  filterTaxonomy: undefined,
  filterResources: false,
  timeframe: 'upcoming',
  limit: 10,
  showSubscribe: true,
  bgColor: undefined,
  textColor: undefined,
  padding: undefined,
})

const containerStyle = computed(() => {
  const p = props.padding
  return {
    backgroundColor: props.bgColor || 'transparent',
    color: props.textColor || 'inherit',
    padding: spacingToCss(p, '60px 24px'),
  }
})

const host = useCanvasHost()
// The site's language, not the visitor's: this block is server-rendered (see useSiteLocale).
const locale = useSiteLocale()


// Most events one month of the grid asks for.
const MONTH_LIMIT = 100

const now = new Date()
const currentYear = ref(now.getFullYear())
const currentMonth = ref(now.getMonth())
const selectedDate = ref<string | null>(null)

const monthPrefix = computed(() => `${currentYear.value}-${String(currentMonth.value + 1).padStart(2, '0')}`)

// What the block asks for: the shown week or month, or the list's upcoming/past events.
const eventsQuery = computed((): Parameters<typeof host.listEvents>[0] => {
  const taxonomy = props.filterTaxonomy || undefined
  if (props.displayMode === 'week') {
    return {
      limit: MONTH_LIMIT,
      from: `${addDays(weekStart.value, -1)}T00:00:00.000Z`,
      to: `${addDays(weekStart.value, 7)}T23:59:59.999Z`,
      taxonomy,
    }
  }
  if (props.displayMode === 'month') {
    // A day either side covers every time zone; each event then lands on its own dates.
    const lastDay = new Date(currentYear.value, currentMonth.value + 1, 0).getDate()
    return {
      limit: MONTH_LIMIT,
      from: `${addDays(`${monthPrefix.value}-01`, -1)}T00:00:00.000Z`,
      to: `${addDays(`${monthPrefix.value}-${String(lastDay).padStart(2, '0')}`, 1)}T23:59:59.999Z`,
      taxonomy,
    }
  }
  return { limit: props.limit, past: props.timeframe === 'past', taxonomy }
})


// ── Weekly timetable ──────────────────────────────────────────────────────

function weekContaining(day: string): string {
  const dow = new Date(`${day}T00:00:00.000Z`).getUTCDay()
  return addDays(day, -((dow - (props.weekStartsOn === 'sunday' ? 0 : 1) + 7) % 7))
}

// The site's own week: a visitor in another zone sees the same week as the venue. Set when
// mounted, because the site's zone arrives with the first load and the page itself is cached.
const weekStart = ref(weekContaining(now.toISOString().slice(0, 10)))

// Loaded with the page (server-rendered, so the events are in the HTML search engines
// read), then again on paging; only the latest answer counts (useBlockData).
const loaded = useBlockData<CanvasEventList>(() => `events:${JSON.stringify(eventsQuery.value)}`, () => host.listEvents(eventsQuery.value))
const events = computed<CanvasEventItem[]>(() => loaded.data.value?.events ?? [])
const timeZone = computed(() => loaded.data.value?.timeZone ?? 'UTC')
const feedUrl = computed(() => loaded.data.value?.feedUrl)
const loading = computed(() => loaded.pending.value && !loaded.data.value)
watch(loaded.error, (err) => { if (err) console.error('Failed to load events:', err) })
const activeTerm = ref('')

const filterTerms = computed(() => {
  const terms = new Map<string, string>()
  for (const event of events.value) for (const term of event.terms ?? []) terms.set(term.slug, term.name)
  return [...terms].map(([slug, name]) => ({ slug, name }))
})

const activeTeacher = ref('')
const activeRoom = ref('')

/** The teachers and rooms the loaded events have, for the visitor's two pickers. */
function resourceOptions(kind: 'teacher' | 'room') {
  const found = new Map<string, string>()
  for (const event of events.value) {
    const r = event[kind]
    if (r) found.set(r.id, r.name)
  }
  return [...found].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name))
}
const teacherOptions = computed(() => (props.filterResources ? resourceOptions('teacher') : []))
const roomOptions = computed(() => (props.filterResources ? resourceOptions('room') : []))

function matches(e: CanvasEventItem): boolean {
  if (activeTerm.value && !e.terms?.some(t => t.slug === activeTerm.value)) return false
  if (activeTeacher.value && e.teacher?.id !== activeTeacher.value) return false
  if (activeRoom.value && e.room?.id !== activeRoom.value) return false
  return true
}

const filteredEvents = computed(() => events.value.filter(matches))

/** "With Anna · Studio 1", or empty. */
function whoWhere(event: CanvasEventItem): string {
  return [event.teacher ? `With ${event.teacher.name}` : '', event.room?.name ?? ''].filter(Boolean).join(' · ')
}

const weekDays = computed(() => {
  const today = todayIn(timeZone.value)
  return Array.from({ length: 7 }, (_, i) => {
    const date = addDays(weekStart.value, i)
    const label = new Date(`${date}T00:00:00.000Z`)
    return {
      date,
      weekday: label.toLocaleDateString(locale.value, { weekday: 'short', timeZone: 'UTC' }),
      day: label.toLocaleDateString(locale.value, { day: 'numeric', month: 'short', timeZone: 'UTC' }),
      isToday: date === today,
      events: events.value
        .filter(e => dayOf(e) === date && matches(e))
        .sort((a, b) => a.eventStartAt.localeCompare(b.eventStartAt)),
    }
  })
})

const weekLabel = computed(() => {
  const format = (day: string) => new Date(`${day}T00:00:00.000Z`).toLocaleDateString(locale.value, { day: 'numeric', month: 'short', timeZone: 'UTC' })
  return `${format(weekStart.value)} – ${format(addDays(weekStart.value, 6))}`
})

// Once a visitor has moved, the week is theirs: the correction below must not undo it.
let weekChosen = false

function moveWeek(weeks: number) {
  weekChosen = true
  weekStart.value = addDays(weekStart.value, weeks * 7)
}

function startTime(event: CanvasEventItem): string {
  if (event.eventAllDay) return 'All day'
  return utcToZoned(event.eventStartAt, timeZone.value).slice(11)
}

/** "Cancelled" / "Postponed" next to an event's title; empty when it's going ahead. */
function statusText(event: CanvasEventItem): string {
  return event.status === 'cancelled' ? 'Cancelled' : event.status === 'postponed' ? 'Postponed' : ''
}

function priceLabel(event: CanvasEventItem): string {
  if (!event.price) return ''
  return formatAmount(event.price, event.currency || 'USD', locale.value)
}

// Once the site's zone is known, the week might be a different one from the guess above.
function useSiteWeek() {
  const siteWeek = weekContaining(todayIn(timeZone.value))
  if (props.displayMode === 'week' && !weekChosen && siteWeek !== weekStart.value) weekStart.value = siteWeek
}
onMounted(useSiteWeek)
watch(timeZone, useSiteWeek)
watch(() => props.weekStartsOn, () => { weekStart.value = weekContaining(weekStart.value) })

function when(event: CanvasEventItem) {
  return formatEventWhen(event, timeZone.value, locale.value, { showZone: mounted.value })
}

function dayOf(event: CanvasEventItem) {
  return eventDay(event.eventStartAt, event.eventAllDay, timeZone.value)
}

function getEventDay(event: CanvasEventItem) {
  return Number(dayOf(event).slice(8, 10))
}

function getEventMonth(event: CanvasEventItem) {
  return new Date(`${dayOf(event)}T00:00:00.000Z`).toLocaleDateString(locale.value, { month: 'short', timeZone: 'UTC' })
}

// webcal:// opens the visitor's calendar app and offers to subscribe. Built in the browser:
// the server render has no window (the events themselves are server-rendered now).
const mounted = ref(false)
const pageHost = ref('')
onMounted(() => {
  mounted.value = true
  pageHost.value = window.location.host
})
const subscribeUrl = computed(() => (pageHost.value && feedUrl.value && props.showSubscribe ? `webcal://${pageHost.value}${feedUrl.value}` : null))

// ── Calendar Month View State & Logic ──────────────────────────────────────────

const monthLabel = computed(() =>
  new Date(Date.UTC(currentYear.value, currentMonth.value, 1)).toLocaleDateString(locale.value, { month: 'long', year: 'numeric', timeZone: 'UTC' }),
)

// 0 = the grid starts on Sunday, 1 = Monday (the block's "Week starts on").
const firstWeekday = computed(() => (props.weekStartsOn === 'sunday' ? 0 : 1))

const weekdays = computed(() => {
  // 2023-01-01 was a Sunday.
  return Array.from({ length: 7 }, (_, i) => new Date(Date.UTC(2023, 0, 1 + firstWeekday.value + i)).toLocaleDateString(locale.value, { weekday: 'short', timeZone: 'UTC' }).slice(0, 2))
})

const daysWithEvents = computed(() => {
  const days = new Set<string>()
  for (const event of filteredEvents.value) for (const day of eventDays(event, timeZone.value)) days.add(day)
  return days
})

const calendarDays = computed(() => {
  const year = currentYear.value
  const month = currentMonth.value
  // Blank cells before the 1st, counted from the week's first day (UTC: the date only, no zone).
  const firstDow = (new Date(Date.UTC(year, month, 1)).getUTCDay() - firstWeekday.value + 7) % 7
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const today = todayIn(timeZone.value)

  const cells: Array<{ date: string | null; day: number | null; isToday: boolean; hasEvents: boolean }> = []

  for (let i = 0; i < firstDow; i++) {
    cells.push({ date: null, day: null, isToday: false, hasEvents: false })
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${monthPrefix.value}-${String(d).padStart(2, '0')}`
    cells.push({ date: dateStr, day: d, isToday: dateStr === today, hasEvents: daysWithEvents.value.has(dateStr) })
  }

  return cells
})

function prevMonth() {
  selectedDate.value = null
  if (currentMonth.value === 0) { currentYear.value--; currentMonth.value = 11 }
  else currentMonth.value--
}

function nextMonth() {
  selectedDate.value = null
  if (currentMonth.value === 11) { currentYear.value++; currentMonth.value = 0 }
  else currentMonth.value++
}

const monthEvents = computed(() => {
  const inView = (day: string) => (selectedDate.value ? day === selectedDate.value : day.startsWith(monthPrefix.value))
  return filteredEvents.value.filter(e => eventDays(e, timeZone.value).some(inView))
})

const selectedLabel = computed(() => selectedDate.value
  ? new Date(`${selectedDate.value}T00:00:00.000Z`).toLocaleDateString(locale.value, { day: 'numeric', month: 'long', timeZone: 'UTC' })
  : '')
</script>

<template>
  <section class="canvas-calendar w-full" :style="containerStyle">
    <div class="mx-auto max-w-5xl px-6">
      <!-- Section Header -->
      <div v-if="title || description" class="text-center mb-12 space-y-3">
        <h2 v-if="title" class="text-3xl font-extrabold tracking-tight leading-tight md:text-4xl text-gray-900 dark:text-white">{{ title }}</h2>
        <p v-if="description" class="text-lg text-gray-500 dark:text-gray-400 max-w-2xl mx-auto whitespace-pre-wrap">{{ description }}</p>
      </div>

      <!-- A visitor's choice of one teacher or one room. -->
      <div v-if="teacherOptions.length || roomOptions.length" class="canvas-calendar-resource-filters flex flex-wrap justify-center gap-3 mb-6">
        <label v-if="teacherOptions.length" class="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
          Teacher
          <select v-model="activeTeacher" class="rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 px-2 py-1 text-sm text-gray-900 dark:text-white">
            <option value="">Any</option>
            <option v-for="t in teacherOptions" :key="t.id" :value="t.id">{{ t.name }}</option>
          </select>
        </label>
        <label v-if="roomOptions.length" class="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
          Room
          <select v-model="activeRoom" class="rounded-lg border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 px-2 py-1 text-sm text-gray-900 dark:text-white">
            <option value="">Any</option>
            <option v-for="r in roomOptions" :key="r.id" :value="r.id">{{ r.name }}</option>
          </select>
        </label>
      </div>

      <!-- 🗓 DISPLAY MODE: WEEKLY TIMETABLE — stays on screen while another week loads. -->
      <div v-if="displayMode === 'week'" class="canvas-timetable mb-8">
        <div class="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div class="flex items-center gap-2">
            <button type="button" class="p-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-500 transition-colors" aria-label="Previous week" @click="moveWeek(-1)">
              <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 19l-7-7 7-7"/></svg>
            </button>
            <span class="text-sm font-semibold text-gray-900 dark:text-white" aria-live="polite">{{ weekLabel }}</span>
            <button type="button" class="p-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-500 transition-colors" aria-label="Next week" @click="moveWeek(1)">
              <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/></svg>
            </button>
          </div>
          <div v-if="filterTerms.length" class="flex flex-wrap gap-1.5" role="group" aria-label="Filter by type">
            <button
              type="button"
              class="px-3 py-1 rounded-full border text-xs font-semibold transition-colors"
              :class="!activeTerm ? 'bg-primary-500 border-primary-500 text-[color:var(--nuxflow-on-primary,#0f172a)]' : 'border-gray-200 dark:border-gray-800 text-gray-600 dark:text-gray-400'"
              :aria-pressed="!activeTerm"
              @click="activeTerm = ''"
            >
              All
            </button>
            <button
              v-for="term in filterTerms"
              :key="term.slug"
              type="button"
              class="px-3 py-1 rounded-full border text-xs font-semibold transition-colors"
              :class="activeTerm === term.slug ? 'bg-primary-500 border-primary-500 text-[color:var(--nuxflow-on-primary,#0f172a)]' : 'border-gray-200 dark:border-gray-800 text-gray-600 dark:text-gray-400'"
              :aria-pressed="activeTerm === term.slug"
              @click="activeTerm = term.slug"
            >
              {{ term.name }}
            </button>
          </div>
        </div>
        <div class="grid grid-cols-1 md:grid-cols-7 gap-2">
          <div
            v-for="day in weekDays"
            :key="day.date"
            class="canvas-timetable-day rounded-xl border border-gray-100 dark:border-white/[0.08] p-2 min-h-24"
            :class="day.isToday ? 'ring-1 ring-primary-500' : ''"
          >
            <p class="text-xs font-semibold text-gray-500 dark:text-gray-400 mb-2">{{ day.weekday }} <span class="font-normal">{{ day.day }}</span></p>
            <a
              v-for="event in day.events"
              :key="`${event.id}:${event.date ?? ''}`"
              :href="event.path"
              class="canvas-timetable-class block rounded-lg bg-primary-50 dark:bg-primary-950/30 hover:ring-1 hover:ring-primary-500 p-2 mb-1.5 transition-shadow"
            >
              <span class="block text-xs font-bold text-primary-600 dark:text-primary-400">{{ startTime(event) }}</span>
              <span class="block text-sm font-semibold leading-snug text-gray-900 dark:text-white">{{ event.title }}<span v-if="statusText(event)" class="canvas-event-status ml-1.5 inline-block rounded bg-amber-100 px-1.5 py-0.5 align-middle text-[10px] font-bold uppercase tracking-wide text-amber-800 dark:bg-amber-900/40 dark:text-amber-300" :data-status="event.status">{{ statusText(event) }}</span></span>
              <span v-if="whoWhere(event)" class="canvas-event-resources block text-xs text-gray-500 dark:text-gray-400">{{ whoWhere(event) }}</span>
              <span v-if="event.eventLocation" class="block text-xs text-gray-500 dark:text-gray-400">{{ event.eventLocation }}</span>
              <span v-if="event.price" class="block text-xs text-gray-500 dark:text-gray-400">{{ priceLabel(event) }}</span>
            </a>
            <p v-if="!loading && day.events.length === 0" class="text-xs text-gray-300 dark:text-gray-700 md:hidden">Nothing on</p>
          </div>
        </div>
      </div>

      <!-- 📅 DISPLAY MODE: MONTH GRID — stays on screen while another month loads. -->
      <div v-else-if="displayMode === 'month'" class="mb-8">
        <div v-if="filterTerms.length" class="flex flex-wrap justify-center gap-1.5 mb-6" role="group" aria-label="Filter by type">
          <button
            type="button"
            class="px-3 py-1 rounded-full border text-xs font-semibold transition-colors"
            :class="!activeTerm ? 'bg-primary-500 border-primary-500 text-[color:var(--nuxflow-on-primary,#0f172a)]' : 'border-gray-200 dark:border-gray-800 text-gray-600 dark:text-gray-400'"
            :aria-pressed="!activeTerm"
            @click="activeTerm = ''"
          >
            All
          </button>
          <button
            v-for="term in filterTerms"
            :key="term.slug"
            type="button"
            class="px-3 py-1 rounded-full border text-xs font-semibold transition-colors"
            :class="activeTerm === term.slug ? 'bg-primary-500 border-primary-500 text-[color:var(--nuxflow-on-primary,#0f172a)]' : 'border-gray-200 dark:border-gray-800 text-gray-600 dark:text-gray-400'"
            :aria-pressed="activeTerm === term.slug"
            @click="activeTerm = term.slug"
          >
            {{ term.name }}
          </button>
        </div>
        <div class="grid grid-cols-1 lg:grid-cols-3 gap-8 items-start">
        <!-- Calendar Month UI -->
        <div class="lg:col-span-2 bg-white dark:bg-gray-900 border border-gray-200 dark:border-gray-800 rounded-2xl p-5 shadow-sm">
          <div class="flex items-center justify-between mb-4">
            <span class="text-sm font-semibold text-gray-900 dark:text-white">{{ monthLabel }}</span>
            <div class="flex gap-1">
              <button class="p-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-500 transition-colors" aria-label="Previous Month" @click="prevMonth">
                <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15 19l-7-7 7-7"/></svg>
              </button>
              <button class="p-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 text-gray-500 transition-colors" aria-label="Next Month" @click="nextMonth">
                <svg class="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M9 5l7 7-7 7"/></svg>
              </button>
            </div>
          </div>

          <div class="grid grid-cols-7 gap-1 text-center text-xs font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider mb-2">
            <div v-for="weekday in weekdays" :key="weekday">{{ weekday }}</div>
          </div>

          <div class="grid grid-cols-7 gap-1">
            <template v-for="(cell, idx) in calendarDays" :key="idx">
              <button
                v-if="cell.date"
                type="button"
                class="aspect-square flex flex-col items-center justify-center rounded-lg text-sm transition-all relative cursor-pointer"
                :class="[
                  selectedDate === cell.date ? 'ring-2 ring-primary-500 bg-primary-50 dark:bg-primary-950/30' : '',
                  cell.isToday ? 'bg-primary-500 text-[color:var(--nuxflow-on-primary,#0f172a)] font-bold hover:bg-primary-600' : 'text-gray-700 dark:text-gray-300 hover:bg-primary-50 dark:hover:bg-primary-950/20',
                ]"
                :aria-pressed="selectedDate === cell.date"
                :aria-label="cell.hasEvents ? `${cell.date}, has events` : cell.date"
                @click="selectedDate = selectedDate === cell.date ? null : cell.date"
              >
                <span>{{ cell.day }}</span>
                <span v-if="cell.hasEvents" class="absolute bottom-1 w-1.5 h-1.5 rounded-full" :class="cell.isToday ? 'bg-[var(--nuxflow-on-primary,#0f172a)]' : 'bg-primary-500'"/>
              </button>
              <div v-else class="aspect-square"/>
            </template>
          </div>
        </div>

        <!-- Highlighted Events List -->
        <div class="space-y-4">
          <h3 class="text-sm font-semibold text-gray-400 dark:text-gray-500 uppercase tracking-wider">
            {{ selectedDate ? `Events on ${selectedLabel}` : `Events in ${monthLabel}` }}
          </h3>
          <div v-if="loading" class="flex justify-center py-6">
            <div class="animate-spin rounded-full h-6 w-6 border-2 border-primary-500 border-t-transparent"/>
          </div>
          <div v-else-if="monthEvents.length === 0" class="text-sm text-gray-500 dark:text-gray-400">
            {{ selectedDate ? 'No events on this date.' : 'No events this month.' }}
          </div>
          <div
            v-for="event in loading ? [] : monthEvents"
            :key="`${event.id}:${event.date ?? ''}`"
            class="border border-gray-100 dark:border-white/[0.08] bg-white/50 dark:bg-gray-900/50 backdrop-blur-sm rounded-xl p-4 shadow-sm hover:border-primary-500/50 transition-colors"
          >
            <h4 class="font-bold text-gray-900 dark:text-white">
              <a v-if="event.path" :href="event.path" class="hover:text-primary-500">{{ event.title }}</a>
              <template v-else>{{ event.title }}</template>
              <span v-if="statusText(event)" class="canvas-event-status ml-1.5 inline-block rounded bg-amber-100 px-1.5 py-0.5 align-middle text-[10px] font-bold uppercase tracking-wide text-amber-800 dark:bg-amber-900/40 dark:text-amber-300" :data-status="event.status">{{ statusText(event) }}</span>
            </h4>
            <p class="text-xs text-primary-500 font-semibold mt-1">{{ when(event) }}</p>
            <p v-if="whoWhere(event)" class="canvas-event-resources text-xs text-gray-500 dark:text-gray-400 mt-0.5">{{ whoWhere(event) }}</p>
            <p v-if="event.eventLocation" class="text-xs text-gray-400 mt-0.5 flex items-center gap-1">
              📍 {{ event.eventLocation }}
            </p>
            <div class="mt-3 flex gap-3">
              <a v-if="event.icsUrl" :href="event.icsUrl" class="text-[11px] font-semibold text-gray-600 dark:text-gray-400 hover:text-primary-500 flex items-center gap-1">
                📅 Add to Calendar
              </a>
              <a v-if="event.rsvp && event.path" :href="event.path" class="text-[11px] font-semibold text-primary-500 hover:underline">
                RSVP →
              </a>
              <a v-else-if="event.eventUrl" :href="safeHref(event.eventUrl)" target="_blank" rel="noopener" class="text-[11px] font-semibold text-primary-500 hover:underline">
                Register →
              </a>
            </div>
          </div>
        </div>
        </div>
      </div>

      <template v-else>
        <div v-if="filterTerms.length" class="flex flex-wrap justify-center gap-1.5 mb-8" role="group" aria-label="Filter by type">
          <button
            type="button"
            class="px-3 py-1 rounded-full border text-xs font-semibold transition-colors"
            :class="!activeTerm ? 'bg-primary-500 border-primary-500 text-[color:var(--nuxflow-on-primary,#0f172a)]' : 'border-gray-200 dark:border-gray-800 text-gray-600 dark:text-gray-400'"
            :aria-pressed="!activeTerm"
            @click="activeTerm = ''"
          >
            All
          </button>
          <button
            v-for="term in filterTerms"
            :key="term.slug"
            type="button"
            class="px-3 py-1 rounded-full border text-xs font-semibold transition-colors"
            :class="activeTerm === term.slug ? 'bg-primary-500 border-primary-500 text-[color:var(--nuxflow-on-primary,#0f172a)]' : 'border-gray-200 dark:border-gray-800 text-gray-600 dark:text-gray-400'"
            :aria-pressed="activeTerm === term.slug"
            @click="activeTerm = term.slug"
          >
            {{ term.name }}
          </button>
        </div>

        <!-- Loading State -->
        <div v-if="loading" class="flex justify-center py-12">
          <div class="animate-spin rounded-full h-8 w-8 border-2 border-primary-500 border-t-transparent"/>
        </div>

        <!-- Empty State -->
        <div v-else-if="filteredEvents.length === 0" class="text-center py-12 bg-gray-50 dark:bg-white/[0.02] border border-gray-100 dark:border-white/[0.08] rounded-2xl">
          <span class="text-3xl">📅</span>
          <p class="text-sm text-gray-500 dark:text-gray-400 mt-2">
            {{ timeframe === 'past' ? 'No past events yet.' : 'No upcoming events scheduled at this time.' }}
          </p>
        </div>

        <!-- 📝 DISPLAY MODE: LIST VIEW -->
        <div v-else class="space-y-6 max-w-3xl mx-auto">
          <div
            v-for="event in filteredEvents"
            :key="`${event.id}:${event.date ?? ''}`"
            class="flex flex-col sm:flex-row gap-5 border border-gray-100 dark:border-white/[0.08] bg-white/50 dark:bg-gray-900/50 backdrop-blur-sm rounded-2xl p-6 shadow-sm hover:shadow-md hover:border-primary-500/30 transition-all"
          >
            <!-- Date Box -->
            <div class="flex sm:flex-col items-center justify-center bg-primary-50 dark:bg-primary-950/30 border border-primary-100/50 dark:border-primary-900/30 rounded-xl px-4 py-3 sm:w-20 text-center flex-shrink-0">
              <span class="text-2xl font-black text-primary-600 dark:text-primary-400">{{ getEventDay(event) }}</span>
              <span class="text-xs font-bold text-primary-500 uppercase tracking-widest sm:mt-1 ml-2 sm:ml-0">{{ getEventMonth(event) }}</span>
            </div>

            <!-- Event Details -->
            <div class="flex-1 space-y-2">
              <h3 class="text-xl font-bold text-gray-900 dark:text-white leading-snug">
                <a v-if="event.path" :href="event.path" class="hover:text-primary-500">{{ event.title }}</a>
                <template v-else>{{ event.title }}</template>
                <span v-if="statusText(event)" class="canvas-event-status ml-1.5 inline-block rounded bg-amber-100 px-1.5 py-0.5 align-middle text-[10px] font-bold uppercase tracking-wide text-amber-800 dark:bg-amber-900/40 dark:text-amber-300" :data-status="event.status">{{ statusText(event) }}</span>
              </h3>
              <p class="text-xs font-semibold text-gray-400 dark:text-gray-500 flex flex-wrap items-center gap-3">
                <span class="flex items-center gap-1">🕒 {{ when(event) }}</span>
                <span v-if="event.eventLocation" class="flex items-center gap-1">📍 {{ event.eventLocation }}</span>
                <span v-if="whoWhere(event)" class="canvas-event-resources flex items-center gap-1">{{ whoWhere(event) }}</span>
              </p>
              <p v-if="event.excerpt" class="text-sm text-gray-500 dark:text-gray-400 line-clamp-2">{{ event.excerpt }}</p>

              <div v-if="timeframe !== 'past'" class="pt-2 flex items-center gap-4">
                <a
                  v-if="event.icsUrl"
                  :href="event.icsUrl"
                  class="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-gray-200 dark:border-gray-800 text-xs font-semibold text-gray-600 dark:text-gray-400 hover:bg-gray-50 dark:hover:bg-gray-800 hover:text-primary-500 transition-colors select-none"
                >
                  📅 Add to Calendar
                </a>
                <a
                  v-if="event.rsvp && event.path"
                  :href="event.path"
                  class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-primary-500 text-xs font-semibold text-[color:var(--nuxflow-on-primary,#0f172a)] hover:bg-primary-600 transition-colors select-none"
                >
                  RSVP
                </a>
                <a
                  v-else-if="event.eventUrl"
                  :href="safeHref(event.eventUrl)"
                  target="_blank"
                  rel="noopener"
                  class="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-primary-500 text-xs font-semibold text-[color:var(--nuxflow-on-primary,#0f172a)] hover:bg-primary-600 transition-colors select-none"
                >
                  Register
                </a>
              </div>
            </div>
          </div>
        </div>
      </template>

      <!-- Subscribe to every event in a calendar app -->
      <p v-if="subscribeUrl && !loading" class="mt-8 text-center text-sm">
        <a :href="subscribeUrl" class="font-semibold text-primary-500 hover:underline">Subscribe to this calendar</a>
      </p>
    </div>
  </section>
</template>

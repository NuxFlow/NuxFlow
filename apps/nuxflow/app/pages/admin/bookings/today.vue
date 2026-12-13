<script setup lang="ts">
// Admin → Today's bookings: one day's confirmed event bookings and appointments in time
// order, to use as a door list. Ticking someone off records that they came
// (server/utils/bookings-today.ts). Editor+, like the attendee and appointment lists.
import type { Attendance, DayList, DayListEntry, DayListPerson } from '#shared/lib/booking-types'
import { addDays, todayIn } from '@nuxflow/canvas/events'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Today\'s bookings' })

const route = useRoute()
const router = useRouter()
const date = ref(typeof route.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(route.query.date) ? route.query.date : '')
const search = ref('')

const hydrated = ref(false)
onMounted(() => { hydrated.value = true })

const { data, pending, error, refresh } = useFetch<DayList>('/_nuxflow/bookings-today', {
  query: computed(() => (date.value ? { date: date.value } : {})),
  server: false,
})
// "Today" is the site's, so the picker starts on what the server says today is.
watch(data, (d) => { if (d && !date.value) date.value = d.date })
watch(date, (d) => { if (d) router.replace({ query: { ...route.query, date: d } }) })

function shiftDay(days: number) {
  const base = date.value || data.value?.date
  if (!base) return
  date.value = addDays(base, days)
}

const dayTitle = computed(() => {
  const d = data.value?.date
  if (!d) return ''
  return new Date(`${d}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
})

// A day still to come is a list to look at, not to tick: nobody can have come yet (QA GAP-018).
const dayIsAhead = computed(() => Boolean(data.value && data.value.date > todayIn(data.value.timeZone)))

function matches(p: DayListPerson): boolean {
  const q = search.value.trim().toLowerCase()
  return !q || p.name.toLowerCase().includes(q) || p.email.toLowerCase().includes(q)
}
const entries = computed<DayListEntry[]>(() => (data.value?.entries ?? [])
  .map(e => ({ ...e, people: e.people.filter(matches) }))
  .filter(e => e.people.length || !search.value.trim()))

const totals = computed(() => {
  let people = 0
  let arrived = 0
  for (const e of data.value?.entries ?? []) {
    for (const p of e.people) {
      people += p.seats
      if (p.attended) arrived += p.seats
    }
  }
  return { people, arrived }
})

function money(amount: number, currency: string | null): string {
  return formatPrice(amount, currency || 'GBP')
}

function payment(p: DayListPerson): { label: string; color: 'success' | 'warning' | 'neutral' } | null {
  if (p.paymentStatus === 'refunded') return { label: 'Refunded', color: 'neutral' }
  if (p.paymentStatus === 'paid') return { label: p.paymentMethod === 'pass' ? 'Class pass' : p.paymentMethod === 'door' ? 'Paid at the door' : 'Paid', color: 'success' }
  if (p.dueAtDoor) return { label: `To pay: ${money(p.dueAtDoor, p.currency)}`, color: 'warning' }
  return null
}

const { run, isRunning } = useAdminAction()
async function mark(entry: DayListEntry, person: DayListPerson, attendance: Attendance) {
  await run(async () => {
    await $fetch<{ attendance: Attendance }>('/_nuxflow/bookings-today', {
      method: 'POST',
      body: { action: 'attendance', kind: entry.kind, id: person.id, attendance },
    })
    // Update in place rather than reloading: someone may be mid-search at the door.
    const original = data.value?.entries.find(e => e.key === entry.key)?.people.find(p => p.id === person.id)
    if (original) {
      original.attendance = attendance
      original.attended = attendance === 'attended'
      // useFetch's data is a shallowRef: tell the totals the list changed.
      triggerRef(data)
    }
  }, { errorTitle: 'Couldn\'t update the list', key: `tick:${person.id}` })
}

function toggle(entry: DayListEntry, person: DayListPerson) {
  return mark(entry, person, person.attended ? null : 'attended')
}

function toggleNoShow(entry: DayListEntry, person: DayListPerson) {
  return mark(entry, person, person.attendance === 'no_show' ? null : 'no_show')
}

function print() {
  window.print()
}
</script>

<template>
  <AdminPage width="default">
    <template #title>
      <h1 class="text-xl font-semibold tracking-tight text-highlighted">Today's bookings</h1>
      <p class="text-sm text-muted">Everyone booked for events and appointments on one day, in time order. Tick people off as they arrive, and mark anyone who didn't come.</p>
    </template>

    <div class="flex flex-wrap items-center gap-2 print:hidden">
      <UButton icon="i-lucide-chevron-left" color="neutral" variant="ghost" aria-label="Previous day" @click="shiftDay(-1)" />
      <UInput v-model="date" type="date" size="sm" aria-label="Day" />
      <UButton icon="i-lucide-chevron-right" color="neutral" variant="ghost" aria-label="Next day" @click="shiftDay(1)" />
      <UInput v-model="search" icon="i-lucide-search" size="sm" placeholder="Find a name or email" class="w-56" data-testid="day-list-search" />
      <div class="ms-auto flex gap-2">
        <UButton icon="i-lucide-refresh-cw" color="neutral" variant="outline" size="sm" :loading="hydrated && pending" @click="() => refresh()">Refresh</UButton>
        <UButton icon="i-lucide-printer" color="neutral" variant="outline" size="sm" @click="print">Print</UButton>
      </div>
    </div>

    <UAlert v-if="error" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(error, 'Could not load the bookings')" />

    <div v-if="(!hydrated || pending) && !data" class="flex justify-center py-12">
      <UIcon name="i-lucide-loader-2" class="w-6 h-6 animate-spin text-gray-400" />
    </div>

    <template v-else-if="data">
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <p class="font-medium text-highlighted">{{ dayTitle }}</p>
        <p class="text-sm text-muted" data-testid="day-list-totals">{{ totals.arrived }} of {{ totals.people }} arrived</p>
      </div>
      <p v-if="dayIsAhead" class="text-sm text-muted" data-testid="day-list-ahead">This day hasn't come yet. You can mark who came from the day itself.</p>
      <UAlert v-if="data.truncated" color="warning" variant="soft" icon="i-lucide-triangle-alert" description="This is a very busy day: only the first 500 bookings of each kind are shown." />

      <UCard v-if="!entries.length">
        <p class="text-center text-sm text-muted py-6">{{ search.trim() ? 'Nobody on this day matches that.' : 'Nothing booked on this day.' }}</p>
      </UCard>

      <section v-for="entry in entries" :key="entry.key" class="rounded-xl border border-gray-200 dark:border-gray-800 overflow-hidden break-inside-avoid" data-testid="day-list-entry">
        <header class="flex flex-wrap items-center justify-between gap-2 bg-gray-50 dark:bg-gray-900 px-4 py-2.5">
          <div class="min-w-0">
            <p class="text-sm font-medium text-highlighted">
              {{ entry.title }}
              <UBadge size="xs" variant="outline" color="neutral" class="ml-1">{{ entry.kind === 'event' ? 'Event' : 'Appointment' }}</UBadge>
              <UBadge v-if="entry.status" size="xs" variant="soft" color="warning" class="ml-1">{{ entry.status === 'cancelled' ? 'Cancelled' : 'Postponed' }}</UBadge>
            </p>
            <p class="text-xs text-muted">{{ entry.when }}<template v-if="entry.location"> · {{ entry.location }}</template></p>
          </div>
          <div class="flex items-center gap-2 text-xs text-muted">
            <span v-if="entry.kind === 'event'">{{ entry.people.reduce((n, p) => n + p.seats, 0) }} booked</span>
            <NuxtLink :to="entry.adminUrl" class="text-primary hover:underline print:hidden">{{ entry.kind === 'event' ? 'Attendee list' : 'Appointments' }}</NuxtLink>
          </div>
        </header>
        <ul class="divide-y divide-gray-100 dark:divide-gray-800">
          <li v-for="person in entry.people" :key="person.id" class="flex flex-wrap items-center gap-3 px-4 py-2.5">
            <UCheckbox
              :model-value="person.attended"
              :disabled="dayIsAhead || isRunning(`tick:${person.id}`)"
              :aria-label="`${person.name} has arrived`"
              @update:model-value="toggle(entry, person)"
            />
            <div class="min-w-0 flex-1">
              <p class="text-sm" :class="person.attended ? 'text-muted line-through' : 'text-highlighted'">
                {{ person.name }}<span v-if="person.seats > 1" class="text-muted"> × {{ person.seats }}</span>
              </p>
              <p class="text-xs text-muted truncate">{{ person.email }}<template v-if="person.phone"> · {{ person.phone }}</template></p>
              <p v-if="person.note" class="text-xs text-muted mt-0.5">“{{ person.note }}”</p>
            </div>
            <UBadge v-if="payment(person)" size="sm" variant="subtle" :color="payment(person)!.color">{{ payment(person)!.label }}</UBadge>
            <UButton
              size="xs"
              :variant="person.attendance === 'no_show' ? 'soft' : 'ghost'"
              :color="person.attendance === 'no_show' ? 'error' : 'neutral'"
              icon="i-lucide-user-x"
              class="print:hidden"
              :aria-pressed="person.attendance === 'no_show'"
              :disabled="dayIsAhead || isRunning(`tick:${person.id}`)"
              :data-testid="`no-show-${person.id}`"
              @click="toggleNoShow(entry, person)"
            >
              {{ person.attendance === 'no_show' ? 'Didn\'t come' : 'No-show' }}
            </UButton>
          </li>
        </ul>
      </section>
    </template>
  </AdminPage>
</template>

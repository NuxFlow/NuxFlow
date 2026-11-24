<script setup lang="ts">
// Admin → Bookings: every upcoming event that takes bookings, with how full it is. Each
// row opens that event's attendee list (/admin/events/:id). Counts only — no one's details.
import type { AdminBookingsOverview } from '#shared/lib/booking-types'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Bookings' })

const { data, pending, error } = useFetch<AdminBookingsOverview>('/api/v1/rsvps', { server: false })
const events = computed(() => data.value?.events ?? [])

function placesText(e: AdminBookingsOverview['events'][number]): string {
  if (e.capacity == null) return `${e.confirmed} booked`
  // A series' total runs across its upcoming dates, so the limit is per date.
  return e.repeats ? `${e.confirmed} booked (${e.capacity} a date)` : `${e.confirmed} of ${e.capacity}`
}

function isFull(e: AdminBookingsOverview['events'][number]): boolean {
  return !e.repeats && e.capacity != null && e.confirmed >= e.capacity
}
</script>

<template>
  <div class="max-w-5xl mx-auto space-y-4">
    <div>
      <h1 class="text-xl font-bold text-gray-900 dark:text-white">Bookings</h1>
      <p class="text-sm text-gray-500 dark:text-gray-400 mt-0.5">
        Upcoming events that take bookings. Open one to see who's coming, add someone or export the list.
      </p>
    </div>

    <UAlert v-if="error" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(error, 'Could not load bookings')" />

    <div v-if="pending && !data" class="flex justify-center py-12">
      <UIcon name="i-lucide-loader-2" class="w-6 h-6 animate-spin text-gray-400" />
    </div>

    <UCard v-else-if="!events.length && !error">
      <div class="text-center py-6 space-y-2">
        <p class="font-medium text-gray-900 dark:text-white">No upcoming events take bookings</p>
        <p class="text-sm text-gray-500 max-w-md mx-auto">
          Turn on <strong>RSVPs</strong> in an event's details (in the editor) and it appears here.
        </p>
        <UButton to="/admin/content?type=event" variant="outline" size="sm">Open Events</UButton>
      </div>
    </UCard>

    <ul v-else class="divide-y divide-gray-100 dark:divide-gray-800 rounded-xl border border-gray-200 dark:border-gray-800 overflow-hidden">
      <li v-for="e in events" :key="e.id">
        <NuxtLink :to="`/admin/events/${e.id}`" class="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-gray-50 dark:hover:bg-gray-900 transition-colors">
          <div class="min-w-0">
            <p class="text-sm font-medium text-gray-900 dark:text-white truncate">
              {{ e.title }}
              <UBadge v-if="e.status !== 'published'" size="xs" variant="soft" color="neutral" class="ml-1">{{ e.status }}</UBadge>
              <UBadge v-if="e.repeats" size="xs" variant="outline" color="neutral" class="ml-1">Repeats</UBadge>
              <UBadge v-if="e.paid" size="xs" variant="outline" color="neutral" class="ml-1">Paid</UBadge>
            </p>
            <p class="text-xs text-gray-500">{{ e.repeats ? `Next: ${e.nextDate}` : e.nextDate }}</p>
          </div>
          <div class="flex flex-wrap items-center gap-2 text-xs">
            <UBadge :color="isFull(e) ? 'warning' : 'primary'" variant="subtle">{{ isFull(e) ? 'Full · ' : '' }}{{ placesText(e) }}</UBadge>
            <UBadge v-if="e.waitlist" color="warning" variant="soft">{{ e.waitlist }} waiting</UBadge>
            <UBadge v-if="e.pending" color="neutral" variant="soft">{{ e.pending }} to confirm</UBadge>
          </div>
        </NuxtLink>
      </li>
    </ul>
  </div>
</template>

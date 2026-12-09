<script lang="ts">
</script>

<script setup lang="ts">
import { EVENT_STATUS_LABELS, type PublicEventInfo } from '#shared/lib/public-page-types'
import { formatEventWhen } from '@nuxflow/canvas/events'

// What an event page shows up top: when, where, and how to come. Time is in the site's own
// zone and labelled, so it reads the same as the invitation wherever the visitor is.
const props = defineProps<{
  event: PublicEventInfo
  /** The content item, for its RSVP list. */
  itemId: string
  locale?: string
}>()

const mounted = ref(false)
onMounted(() => { mounted.value = true })

const when = computed(() => formatEventWhen(
  { eventStartAt: props.event.startAt, eventEndAt: props.event.endAt, eventAllDay: props.event.allDay },
  props.event.timeZone || 'UTC',
  props.locale || 'en',
  { showZone: mounted.value },
))
// A link from a timetable can name a date of a series, which isn't in the cached page.
const route = useRoute()
const dateQuery = computed(() => (typeof route.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(route.query.date) ? route.query.date : ''))
const icsLink = computed(() => (props.event.icsUrl && mounted.value && dateQuery.value ? `${props.event.icsUrl}?date=${dateQuery.value}` : props.event.icsUrl))
const statusLabel = computed(() => EVENT_STATUS_LABELS[props.event.status ?? 'scheduled'])
const link = computed(() => (props.event.url && /^https?:\/\//i.test(props.event.url) ? props.event.url : null))
</script>

<template>
  <section class="nuxflow-event-details rounded-2xl border border-gray-200 dark:border-gray-800 p-5 space-y-4" aria-label="Event details">
    <p v-if="statusLabel" class="nuxflow-event-status flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800 dark:bg-amber-950/40 dark:text-amber-300" :data-status="event.status" role="status">
      <UIcon :name="event.status === 'cancelled' ? 'i-lucide-circle-x' : 'i-lucide-clock-alert'" class="size-4 shrink-0" aria-hidden="true" />
      {{ event.status === 'cancelled' ? 'This event has been cancelled.' : 'This event has been postponed. New dates to follow.' }}
    </p>
    <dl class="space-y-2 text-sm">
      <div class="flex items-start gap-2.5">
        <dt><UIcon name="i-lucide-calendar-days" class="w-4 h-4 mt-0.5 text-primary-500" /><span class="sr-only">When</span></dt>
        <!-- Formatted by the Worker and then the browser, whose date libraries can differ by a space. -->
        <dd class="font-medium text-gray-900 dark:text-white" data-allow-mismatch="text">
          <template v-if="event.repeats">{{ event.repeats }}. Next: </template>{{ when }}
        </dd>
      </div>
      <div v-if="event.price" class="flex items-start gap-2.5">
        <dt><UIcon name="i-lucide-tag" class="w-4 h-4 mt-0.5 text-primary-500" /><span class="sr-only">Price</span></dt>
        <dd class="text-gray-700 dark:text-gray-300" data-allow-mismatch="text">{{ formatPrice(event.price, event.currency ?? 'USD') }} per place</dd>
      </div>
      <div v-if="event.location || event.room" class="flex items-start gap-2.5">
        <dt><UIcon name="i-lucide-map-pin" class="w-4 h-4 mt-0.5 text-primary-500" /><span class="sr-only">Where</span></dt>
        <dd class="text-gray-700 dark:text-gray-300" data-testid="event-room">{{ [event.room?.name, event.location].filter(Boolean).join(', ') }}</dd>
      </div>
      <div v-if="event.teacher" class="flex items-start gap-2.5">
        <dt><UIcon name="i-lucide-user-round" class="w-4 h-4 mt-0.5 text-primary-500" /><span class="sr-only">Teacher</span></dt>
        <dd class="text-gray-700 dark:text-gray-300" data-testid="event-teacher">
          With {{ event.teacher.name }}
          <span v-if="event.teacher.description" class="block text-xs text-gray-500 dark:text-gray-400 whitespace-pre-line">{{ event.teacher.description }}</span>
        </dd>
      </div>
    </dl>
    <div v-if="event.icsUrl || link" class="flex flex-wrap gap-2">
      <UButton v-if="icsLink" :href="icsLink" external variant="outline" color="neutral" size="sm" icon="i-lucide-calendar-plus">
        Add to calendar
      </UButton>
      <UButton v-if="link && !statusLabel" :href="link" target="_blank" rel="noopener" external :variant="event.rsvp ? 'outline' : 'solid'" size="sm" icon="i-lucide-external-link">
        Register
      </UButton>
    </div>
    <PublicEventRsvp v-if="event.rsvp" :item-id="itemId" />
  </section>
</template>

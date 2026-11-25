<script setup lang="ts">
import type { PublicSite } from '#shared/lib/public-site-types'
import { eventDay, formatEventWhen } from '@nuxflow/canvas/events'
import type { CanvasEventItem, CanvasEventList } from '@nuxflow/canvas'

const route = useRoute()
const router = useRouter()

const timeframe = computed<'upcoming' | 'past'>(() => route.query.past === '1' ? 'past' : 'upcoming')

const { data, error } = await useFetch<CanvasEventList>('/api/public/events', {
  query: computed(() => ({
    limit: 50,
    past: timeframe.value === 'past' ? '1' : '0',
  })),
  headers: useRequestHeaders(['host']),
})

const { data: site } = await useFetch<PublicSite>('/api/public/site', { headers: useRequestHeaders(['host']) })
const canonicalBase = computed(() => site.value?.canonicalBase ?? '')
const siteName = computed(() => site.value?.name ?? '')
const timeZone = computed(() => data.value?.timeZone || site.value?.timezone || 'UTC')
const events = computed<CanvasEventItem[]>(() => data.value?.events ?? [])

const pageTitle = computed(() => timeframe.value === 'past' ? 'Past Events' : 'Events')
const pageDesc = computed(() => {
  const who = siteName.value ? ` at ${siteName.value}` : ''
  return timeframe.value === 'past' ? `Past events${who}.` : `Upcoming events${who}.`
})
const pageUrl = computed(() => canonicalBase.value ? `${canonicalBase.value}/events${timeframe.value === 'past' ? '?past=1' : ''}` : '')

useSeoMeta({
  title: pageTitle,
  description: pageDesc,
  ogType: 'website',
  ogTitle: computed(() => siteName.value ? `${pageTitle.value} — ${siteName.value}` : pageTitle.value),
  ogDescription: pageDesc,
  ogUrl: pageUrl,
  ogImage: computed(() => site.value?.seo?.ogImage || undefined),
  twitterCard: 'summary',
})

useHead({
  script: computed(() => {
    if (!data.value || !canonicalBase.value) return []
    return [{
      type: 'application/ld+json',
      innerHTML: JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: pageTitle.value,
        description: pageDesc.value,
        url: pageUrl.value,
        mainEntity: {
          '@type': 'ItemList',
          numberOfItems: events.value.length,
          itemListElement: events.value.map((e, i) => ({
            '@type': 'ListItem',
            position: i + 1,
            url: e.path ? `${canonicalBase.value}${e.path}` : pageUrl.value,
            name: e.title,
          })),
        },
        ...(siteName.value ? { publisher: { '@type': 'Organization', name: siteName.value } } : {}),
      }),
    }]
  }),
})

function setTimeframe(next: 'upcoming' | 'past') {
  router.push({ query: next === 'past' ? { past: '1' } : {} })
}

function dayOf(event: CanvasEventItem) {
  return eventDay(event.eventStartAt, event.eventAllDay, timeZone.value)
}

function getEventDay(event: CanvasEventItem) {
  return Number(dayOf(event).slice(8, 10))
}

function getEventMonth(event: CanvasEventItem) {
  return new Date(`${dayOf(event)}T00:00:00.000Z`).toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' })
}

function when(event: CanvasEventItem) {
  return formatEventWhen(event, timeZone.value)
}

const pageHost = ref('')
onMounted(() => { pageHost.value = window.location.host })
const subscribeUrl = computed(() => (pageHost.value && data.value?.feedUrl ? `webcal://${pageHost.value}${data.value.feedUrl}` : null))
</script>

<template>
  <div class="max-w-4xl mx-auto px-4 py-12 space-y-8">
    <div class="flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 class="text-3xl font-bold text-gray-900 dark:text-white">{{ pageTitle }}</h1>
        <p class="mt-1 text-gray-500 text-sm">
          {{ events.length }} {{ events.length === 1 ? 'event' : 'events' }}
        </p>
      </div>
      <div class="flex items-center gap-1 bg-gray-100 dark:bg-gray-800 rounded-lg p-1">
        <button
          type="button"
          class="px-3 py-1.5 rounded-md text-xs font-semibold transition-colors"
          :class="timeframe === 'upcoming' ? 'bg-white dark:bg-gray-700 shadow text-gray-900 dark:text-white' : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'"
          @click="setTimeframe('upcoming')"
        >
          Upcoming
        </button>
        <button
          type="button"
          class="px-3 py-1.5 rounded-md text-xs font-semibold transition-colors"
          :class="timeframe === 'past' ? 'bg-white dark:bg-gray-700 shadow text-gray-900 dark:text-white' : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'"
          @click="setTimeframe('past')"
        >
          Past
        </button>
      </div>
    </div>

    <div v-if="error" class="rounded-2xl border border-red-200 dark:border-red-900/50 bg-red-50/50 dark:bg-red-950/20 p-6 text-sm text-red-600 dark:text-red-400">
      Could not load events right now. Please try again later.
    </div>

    <div v-else-if="events.length === 0" class="text-center py-16 rounded-2xl border border-gray-200 dark:border-gray-800 bg-gray-50/50 dark:bg-gray-900/30">
      <UIcon name="i-lucide-calendar" class="w-10 h-10 mx-auto text-gray-300 dark:text-gray-600 mb-3" />
      <p class="text-sm text-gray-500 dark:text-gray-400">
        {{ timeframe === 'past' ? 'No past events yet.' : 'No upcoming events scheduled right now.' }}
      </p>
    </div>

    <div v-else class="space-y-5">
      <article
        v-for="event in events"
        :key="`${event.id}:${event.date ?? ''}`"
        class="flex flex-col sm:flex-row gap-5 rounded-2xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 p-6 shadow-sm hover:border-primary-500/40 transition-colors"
      >
        <div class="flex sm:flex-col items-center justify-center rounded-xl bg-primary-50 dark:bg-primary-950/40 border border-primary-100/60 dark:border-primary-900/40 px-4 py-3 sm:w-20 text-center shrink-0">
          <span class="text-2xl font-black text-primary-600 dark:text-primary-400">{{ getEventDay(event) }}</span>
          <span class="text-xs font-bold text-primary-500 uppercase tracking-widest sm:mt-1 ml-2 sm:ml-0">{{ getEventMonth(event) }}</span>
        </div>

        <div class="flex-1 min-w-0 space-y-2">
          <h2 class="text-xl font-bold text-gray-900 dark:text-white leading-snug">
            <NuxtLink v-if="event.path" :to="event.path" class="hover:text-primary-500 transition-colors">
              {{ event.title }}
            </NuxtLink>
            <template v-else>{{ event.title }}</template>
          </h2>
          <p class="text-xs font-medium text-gray-500 dark:text-gray-400 flex flex-wrap items-center gap-3">
            <span class="inline-flex items-center gap-1">
              <UIcon name="i-lucide-clock" class="w-3.5 h-3.5" />
              {{ when(event) }}
            </span>
            <span v-if="event.eventLocation" class="inline-flex items-center gap-1">
              <UIcon name="i-lucide-map-pin" class="w-3.5 h-3.5" />
              {{ event.eventLocation }}
            </span>
          </p>
          <p v-if="event.excerpt" class="text-sm text-gray-600 dark:text-gray-400 line-clamp-2">{{ event.excerpt }}</p>
          <div v-if="timeframe !== 'past'" class="pt-2 flex flex-wrap items-center gap-3">
            <UButton v-if="event.icsUrl" :href="event.icsUrl" external size="xs" variant="outline" color="neutral" icon="i-lucide-calendar-plus">
              Add to calendar
            </UButton>
            <UButton v-if="event.rsvp && event.path" :to="event.path" size="xs">
              RSVP
            </UButton>
            <UButton v-else-if="event.eventUrl" :href="event.eventUrl" external target="_blank" rel="noopener" size="xs">
              Register
            </UButton>
          </div>
        </div>
      </article>
    </div>

    <p v-if="subscribeUrl" class="text-center text-sm pt-2">
      <a :href="subscribeUrl" class="font-semibold text-primary-500 hover:underline">Subscribe to this calendar</a>
    </p>
  </div>
</template>

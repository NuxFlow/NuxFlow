<script setup lang="ts">
import type { AppointmentLinkResult } from '#shared/lib/booking-types'
// Where an appointment email's links land (server/utils/appointments.ts):
// ?do=confirm|cancel|stop-follow-up&id=&token=. Nothing happens until the button is pressed, because mail
// scanners open links. Reads and posts /_nuxflow/appointments (not /api; see that route).
useSeoMeta({ title: 'Your appointment', robots: 'noindex,nofollow' })

const route = useRoute()
const action = computed(() => (route.query.do === 'cancel' || route.query.do === 'stop-follow-up' ? route.query.do : 'confirm'))
const id = computed(() => String(route.query.id ?? ''))
const token = computed(() => String(route.query.token ?? ''))

const info = ref<AppointmentLinkResult | null>(null)
const done = ref<AppointmentLinkResult | null>(null)
const failed = ref('')
const busy = ref(false)

onMounted(async () => {
  if (!id.value || !token.value) {
    failed.value = 'This link is incomplete.'
    return
  }
  try {
    info.value = await $fetch<AppointmentLinkResult>('/_nuxflow/appointments', { query: { do: action.value, id: id.value, token: token.value } })
  }
  catch (e: unknown) {
    failed.value = getErrorMessage(e, 'This link isn\'t valid.')
  }
})

async function press() {
  busy.value = true
  failed.value = ''
  try {
    done.value = await $fetch<AppointmentLinkResult>('/_nuxflow/appointments', { method: 'POST', body: { action: action.value, id: id.value, token: token.value } })
  }
  catch (e: unknown) {
    failed.value = getErrorMessage(e, 'Something went wrong. Please try again.')
  }
  finally {
    busy.value = false
  }
}

const heading = computed(() => {
  if (action.value === 'stop-follow-up') return 'Stop thank-you emails'
  if (action.value === 'confirm') return 'Confirm your appointment'
  return info.value?.status === 'requested' ? 'Withdraw your request' : 'Cancel your appointment'
})

const shown = computed(() => done.value ?? info.value)
</script>

<template>
  <div class="max-w-md mx-auto px-4 py-20 space-y-4 text-center">
    <h1 class="text-2xl font-bold">{{ heading }}</h1>
    <p v-if="failed" class="text-red-600 dark:text-red-400" role="alert">{{ failed }}</p>
    <NuxtLink v-if="failed" to="/" class="inline-block text-sm underline opacity-80">Back to the site</NuxtLink>

    <template v-if="shown && action === 'stop-follow-up'">
      <div role="status" class="space-y-3">
        <p v-if="shown.stopped" class="font-medium">Done. We won't send you thank-you or review emails after your appointments. You'll still get emails about the bookings themselves.</p>
        <template v-else>
          <p class="opacity-80">We won't email you after your appointments any more. You'll still get emails about the bookings themselves, such as reminders.</p>
          <UButton :loading="busy" size="lg" @click="press">Stop these emails</UButton>
        </template>
      </div>
      <UButton :to="shown.path" variant="ghost">Back to the site</UButton>
    </template>

    <template v-else-if="shown">
      <p class="font-semibold">{{ shown.service }}</p>
      <p class="opacity-80">{{ shown.when }}</p>

      <div role="status" class="space-y-3">
        <template v-if="done">
          <p v-if="done.status === 'confirmed'" class="font-medium">You're booked. We've emailed you the details.</p>
          <p v-else-if="done.status === 'requested'" class="font-medium">Your request has been sent. The time is kept for you, and we'll email you once it's accepted.</p>
          <p v-else-if="done.status === 'taken'" class="font-medium">Sorry, that time has gone to someone else. Please choose another.</p>
          <p v-else-if="done.status === 'cancelled'" class="font-medium">
            {{ info?.status === 'requested' ? 'Your request is withdrawn.' : 'Your appointment is cancelled.' }}{{ done.refund ? ' Your payment has been refunded; it can take a few days to reach your account.' : '' }}
          </p>
          <p v-else-if="done.tooLate" class="font-medium">This appointment has already started, so it can't be cancelled here.</p>
        </template>

        <template v-else-if="info">
          <p v-if="info.status === 'cancelled'">This appointment has been cancelled.</p>
          <p v-else-if="action === 'confirm' && info.status === 'confirmed'">This appointment is already confirmed.</p>
          <p v-else-if="action === 'confirm' && info.status === 'requested'">Your request has been sent. We'll email you once it's accepted.</p>
          <template v-else-if="action === 'confirm'">
            <UButton :loading="busy" size="lg" @click="press">Yes, confirm my appointment</UButton>
          </template>
          <template v-else>
            <p v-if="info.refund" class="text-sm opacity-80">You'll get your payment back.</p>
            <p v-else-if="info.tooLate" class="text-sm opacity-80">It's too late to get a refund, but you can still cancel to free the time.</p>
            <UButton :loading="busy" size="lg" color="error" @click="press">{{ info.status === 'requested' ? 'Withdraw my request' : 'Cancel my appointment' }}</UButton>
          </template>
        </template>
      </div>

      <UButton :to="shown.path" variant="ghost">Back to the site</UButton>
    </template>
  </div>
</template>

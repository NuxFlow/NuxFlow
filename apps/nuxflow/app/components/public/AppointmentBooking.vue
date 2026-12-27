<script setup lang="ts">
import type { AppointmentFreeTimes, BookingAnswer } from '#shared/lib/booking-types'
import type { PublicSite } from '#shared/lib/public-site-types'
// The Appointment block's picker and form (CanvasHost.appointmentBooking). The page is cached
// whole, so free times are fetched here, in the browser. Reads and posts
// /_nuxflow/appointments (not /api; see that route). The page's intake form, when it has one,
// is answered here before the booking goes through — server/utils/booking-intake.ts.
import type { PublicFormField, PublicIntakeForm } from '#shared/lib/form-types'
import { hiddenFieldNames, isFilled } from '#shared/lib/form-logic'

const props = defineProps<{ block: string; askPhone?: boolean }>()

/** The free times, plus the intake form the route adds when the page asks for one. */
type FreeTimes = AppointmentFreeTimes & { intake: PublicIntakeForm | null }

const { data: site } = usePublicSite()
const { user } = useUserSession()
// Signed in, the form starts with the account's details; staff booking for someone else
// (or testing) need a quick way to start from empty (QA GAP-016).
const showClearDetails = computed(() => Boolean(user.value?.email) && email.value === user.value?.email)
function clearDetails() {
  name.value = ''
  email.value = ''
}
const uid = useId()

const free = ref<FreeTimes | null>(null)
const failedToLoad = ref(false)
const loadingTimes = ref(false)
const day = ref('')
const start = ref('')
const name = ref('')
const email = ref('')
const phone = ref('')
const note = ref('')
const noFollowUp = ref(false)
const website = ref('')
const { token: turnstileToken, widget: turnstileWidget, reset: resetTurnstile } = useTurnstileWidget()
const sending = ref(false)
const errorMessage = ref('')
const result = ref<'pending' | 'requested' | 'confirmed' | null>(null)

const path = () => window.location.pathname.replace(/^\/+|\/+$/g, '')

// A booking in one block of the page tells the page's other booking blocks to show what's
// free now (they share one diary), so they don't keep offering a time just taken (QA BUG-037).
const BOOKED_EVENT = 'nuxflow:appointment-booked'

async function load(from?: string, keepDay?: string) {
  loadingTimes.value = true
  try {
    const loaded = await $fetch<FreeTimes>('/_nuxflow/appointments', { query: { path: path(), block: props.block, from } })
    const firstLoad = !free.value
    free.value = loaded
    if (firstLoad) seedIntake(loaded.intake?.fields ?? [])
    day.value = (keepDay && loaded.days.find(d => d.date === keepDay && d.times.length)?.date)
      || loaded.days.find(d => d.times.length)?.date || ''
    start.value = ''
  }
  catch {
    failedToLoad.value = true
  }
  finally {
    loadingTimes.value = false
  }
}

// Online services can show times in the visitor's own zone (the block's switch). Only known
// in the browser, and this component only runs there.
const visitorZone = ref('')
const ownZone = ref(true)
const canShowOwnZone = computed(() => Boolean(free.value?.service.visitorTime && visitorZone.value && visitorZone.value !== free.value.timeZone))
const showOwnZone = computed(() => canShowOwnZone.value && ownZone.value)

/** A start time as the visitor reads it: their clock, with the day when it isn't the same date. */
function timeLabel(t: { start: string; time: string }, date: string): string {
  if (!showOwnZone.value) return t.time
  const at = new Date(t.start)
  const time = at.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: visitorZone.value })
  const localDate = at.toLocaleDateString('en-CA', { timeZone: visitorZone.value })
  return localDate === date ? time : `${time} ${at.toLocaleDateString(undefined, { weekday: 'short', timeZone: visitorZone.value })}`
}

onMounted(() => {
  try {
    visitorZone.value = Intl.DateTimeFormat().resolvedOptions().timeZone || ''
  }
  catch {
    visitorZone.value = ''
  }
  name.value = user.value?.name ?? ''
  email.value = user.value?.email ?? ''
  load()
  window.addEventListener(BOOKED_EVENT, onBookedElsewhere)
})
onBeforeUnmount(() => window.removeEventListener(BOOKED_EVENT, onBookedElsewhere))

function onBookedElsewhere(e: Event) {
  // Not this block's own booking, and not while this visitor is mid-way through one.
  if ((e as CustomEvent).detail === props.block || result.value || sending.value || !free.value) return
  void load(free.value.days[0]?.date, day.value)
}

const chosenDay = computed(() => free.value?.days.find(d => d.date === day.value) ?? null)
const chosenTime = computed(() => chosenDay.value?.times.find(t => t.start === start.value) ?? null)
const anyTimes = computed(() => free.value?.days.some(d => d.times.length) ?? false)
const paid = computed(() => Boolean(free.value?.service.price))

function dayLabel(date: string, part: 'weekday' | 'day' | 'month') {
  const d = new Date(`${date}T12:00:00Z`)
  if (part === 'weekday') return d.toLocaleDateString(undefined, { weekday: 'short', timeZone: 'UTC' })
  if (part === 'month') return d.toLocaleDateString(undefined, { month: 'short', timeZone: 'UTC' })
  return String(d.getUTCDate())
}
function longDay(date: string) {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })
}

const priceText = computed(() => (free.value?.service.price ? formatPrice(free.value.service.price, free.value.service.currency) : 'Free'))
const cancelNote = computed(() => {
  const s = free.value?.service
  if (!s?.price) return ''
  if (!s.cancelHours) return 'Cancel any time before it starts for a refund.'
  return s.cancelHours % 24 === 0
    ? `Cancel at least ${s.cancelHours / 24} ${s.cancelHours === 24 ? 'day' : 'days'} before for a refund.`
    : `Cancel at least ${s.cancelHours} ${s.cancelHours === 1 ? 'hour' : 'hours'} before for a refund.`
})

// ── Intake form ─────────────────────────────────────────────────────────────
const intakeValues = ref<Record<string, unknown>>({})
const intakeFields = computed(() => free.value?.intake?.fields ?? [])
const intakeHidden = computed(() => hiddenFieldNames(intakeFields.value, intakeValues.value))
const shownIntakeFields = computed(() => intakeFields.value.filter(f => !intakeHidden.value.has(f.name)))
function seedIntake(fields: PublicFormField[]) {
  intakeValues.value = Object.fromEntries(fields.map(f => [f.name, f.type === 'checkbox' ? [] : f.type === 'hidden' ? f.placeholder ?? '' : '']))
}
function missingIntake(): string | null {
  const field = shownIntakeFields.value.find(f => f.required && f.type !== 'step' && f.type !== 'computed' && !isFilled(intakeValues.value[f.name]))
  return field ? field.label || field.name : null
}
function intakeAnswers(): Record<string, unknown> | undefined {
  if (!free.value?.intake) return undefined
  return Object.fromEntries(shownIntakeFields.value.filter(f => f.type !== 'step').map(f => [f.name, intakeValues.value[f.name]]))
}

async function submit() {
  errorMessage.value = ''
  if (!start.value) {
    errorMessage.value = 'Please choose a time.'
    return
  }
  const missing = missingIntake()
  if (missing) {
    errorMessage.value = `Please answer "${missing}".`
    return
  }
  sending.value = true
  try {
    const answer = await $fetch<BookingAnswer>('/_nuxflow/appointments', {
      method: 'POST',
      body: {
        action: 'book',
        path: path(),
        block: props.block,
        start: start.value,
        name: name.value,
        email: email.value,
        phone: phone.value || undefined,
        note: note.value || undefined,
        website: website.value || undefined,
        turnstileToken: turnstileToken.value || undefined,
        intake: intakeAnswers(),
        timeZone: visitorZone.value || undefined,
        noFollowUp: noFollowUp.value || undefined,
      },
    })
    if (answer.status === 'checkout' && answer.url) {
      window.location.href = answer.url
      return
    }
    result.value = answer.status === 'confirmed' || answer.status === 'requested' ? answer.status : 'pending'
    window.dispatchEvent(new CustomEvent(BOOKED_EVENT, { detail: props.block }))
  }
  catch (e: unknown) {
    errorMessage.value = getErrorMessage(e, 'Something went wrong. Please try again.')
    // Someone else may have taken it: show what's free now, on the same day. The message
    // stays visible above the times, since the form goes until another time is picked.
    if (/taken/i.test(errorMessage.value)) await load(free.value?.days[0]?.date, day.value)
  }
  finally {
    sending.value = false
    resetTurnstile()
  }
}
</script>

<template>
  <div class="nuxflow-appointment space-y-5">
    <p v-if="failedToLoad" class="text-center text-sm opacity-70">Booking isn't available at the moment. Please get in touch instead.</p>

    <template v-else-if="free">
      <p class="text-center text-sm opacity-80">
        <span class="font-semibold">{{ free.service.name }}</span> · {{ free.service.durationText }} · {{ priceText }}
      </p>
      <p v-if="free.service.location" class="canvas-appointment-location -mt-3 flex items-center justify-center gap-1.5 text-center text-sm opacity-70">
        <UIcon name="i-lucide-map-pin" class="size-4 shrink-0" aria-hidden="true" />
        <span>{{ free.service.location }}</span>
      </p>
      <p v-if="free.service.approval && !result" class="canvas-appointment-approval -mt-3 text-center text-sm opacity-70">
        Bookings are requests: we'll confirm yours by email.
      </p>

      <div v-if="result" role="status" class="rounded-xl border border-current/15 p-5 text-center space-y-1">
        <template v-if="result === 'pending'">
          <p class="font-semibold">Check your inbox</p>
          <p v-if="free.service.approval" class="text-sm opacity-80">We've sent a link to <strong>{{ email }}</strong>. Click it within 15 minutes to send your request. We'll then let you know by email once it's accepted.</p>
          <p v-else class="text-sm opacity-80">We've sent a link to <strong>{{ email }}</strong>. Click it within 15 minutes to confirm your appointment; after that the time may go to someone else.</p>
        </template>
        <template v-else-if="result === 'requested'">
          <p class="font-semibold">Request sent</p>
          <p class="text-sm opacity-80">{{ chosenDay ? longDay(chosenDay.date) : '' }}<template v-if="chosenTime && chosenDay">, {{ timeLabel(chosenTime, chosenDay.date) }}</template>. The time is kept for you, and we'll let you know once it's accepted.</p>
        </template>
        <template v-else>
          <p class="font-semibold">You're booked</p>
          <p class="text-sm opacity-80">{{ chosenDay ? longDay(chosenDay.date) : '' }}<template v-if="chosenTime && chosenDay">, {{ timeLabel(chosenTime, chosenDay.date) }}</template></p>
        </template>
      </div>

      <template v-else>
        <div>
          <div class="mb-2 flex items-center justify-between gap-2">
            <p :id="`${uid}-days`" class="font-semibold">Choose a day</p>
            <div class="flex gap-1">
              <UButton size="xs" variant="ghost" icon="i-lucide-chevron-left" :disabled="!free.previous || loadingTimes" aria-label="Earlier days" @click="load(free.previous ?? undefined)" />
              <UButton size="xs" variant="ghost" icon="i-lucide-chevron-right" :disabled="!free.next || loadingTimes" aria-label="Later days" @click="load(free.next ?? undefined)" />
            </div>
          </div>
          <div class="canvas-appointment-days flex gap-2 overflow-x-auto pb-1" role="group" :aria-labelledby="`${uid}-days`">
            <button
              v-for="d in free.days"
              :key="d.date"
              type="button"
              class="canvas-appointment-day flex min-w-14 flex-col items-center rounded-lg border px-2 py-1.5 text-xs disabled:opacity-35"
              :class="day === d.date ? 'border-primary-500 bg-primary-500 text-[color:var(--nuxflow-on-primary,#0f172a)]' : 'border-current/20'"
              :disabled="!d.times.length"
              :data-date="d.date"
              :aria-pressed="day === d.date"
              :aria-label="`${longDay(d.date)}${d.times.length ? '' : ', no free times'}`"
              @click="day = d.date; start = ''"
            >
              <span>{{ dayLabel(d.date, 'weekday') }}</span>
              <span class="text-base font-semibold">{{ dayLabel(d.date, 'day') }}</span>
              <span>{{ dayLabel(d.date, 'month') }}</span>
            </button>
          </div>
          <p v-if="!anyTimes" class="mt-2 text-sm opacity-70">No free times in these days.{{ free.next ? ' Try later days.' : '' }}</p>
        </div>

        <div v-if="chosenDay?.times.length">
          <p :id="`${uid}-times`" class="mb-2 font-semibold">Choose a time <span class="font-normal text-sm opacity-70">({{ longDay(chosenDay.date) }})</span></p>
          <div class="canvas-appointment-times grid grid-cols-3 gap-2 sm:grid-cols-5" role="group" :aria-labelledby="`${uid}-times`">
            <button
              v-for="t in chosenDay.times"
              :key="t.start"
              type="button"
              class="canvas-appointment-time rounded-lg border px-2 py-2 text-sm"
              :class="start === t.start ? 'border-primary-500 bg-primary-500 text-[color:var(--nuxflow-on-primary,#0f172a)]' : 'border-current/20 hover:border-current/50'"
              :aria-pressed="start === t.start"
              @click="start = t.start; errorMessage = ''"
            >{{ timeLabel(t, chosenDay.date) }}</button>
          </div>
        </div>

        <p v-if="anyTimes" class="canvas-appointment-zone text-xs opacity-70">
          <template v-if="showOwnZone">Times are shown in your time zone ({{ visitorZone }}).</template>
          <template v-else>Times are shown in the business's time zone ({{ free.timeZone }}).</template>
          <button v-if="canShowOwnZone" type="button" class="ml-1 underline" @click="ownZone = !ownZone">
            {{ showOwnZone ? `Show ${free.timeZone} times` : 'Show my time' }}
          </button>
        </p>

        <p v-if="errorMessage && !chosenTime" class="text-sm text-red-600 dark:text-red-400" role="alert">{{ errorMessage }}</p>
        <form v-if="chosenTime" class="canvas-appointment-form space-y-3" @submit.prevent="submit">
          <p class="font-semibold">Your details</p>
          <p v-if="showClearDetails" class="text-xs text-gray-500 dark:text-gray-400">
            Booking for someone else? <button type="button" class="underline hover:no-underline" data-testid="booking-clear-details" @click="clearDetails">Clear my details</button>
          </p>
          <div class="grid gap-3 sm:grid-cols-2">
            <UFormField label="Your name" :name="`${uid}-name`" required>
              <UInput v-model="name" required maxlength="100" autocomplete="name" class="w-full" />
            </UFormField>
            <UFormField label="Email" :name="`${uid}-email`" required>
              <UInput v-model="email" type="email" required maxlength="254" autocomplete="email" class="w-full" />
            </UFormField>
            <UFormField v-if="askPhone" label="Phone" :name="`${uid}-phone`" hint="Optional">
              <UInput v-model="phone" type="tel" maxlength="40" autocomplete="tel" class="w-full" />
            </UFormField>
          </div>
          <UFormField label="Anything we should know?" :name="`${uid}-note`" hint="Optional">
            <UTextarea v-model="note" :rows="2" maxlength="1000" class="w-full" />
          </UFormField>
          <fieldset v-if="free.intake && shownIntakeFields.length" class="space-y-3 rounded-lg border border-current/15 p-3">
            <legend class="px-1 text-sm font-semibold">{{ free.intake.name }}</legend>
            <p class="text-xs opacity-70">Please fill this in before booking.</p>
            <FormsFormFieldList :fields="shownIntakeFields" :values="intakeValues" @update="(fieldName, value) => { intakeValues[fieldName] = value }" />
          </fieldset>
          <UCheckbox
            v-if="free.followUp"
            v-model="noFollowUp"
            label="Don't send me a thank-you email afterwards"
            description="Otherwise we'll email you once after your appointment, and may ask for a review. You can stop it any time."
          />
          <div class="absolute -left-[9999px] w-px h-px overflow-hidden" aria-hidden="true">
            <label :for="`${uid}-website`">Website</label>
            <input :id="`${uid}-website`" v-model="website" type="text" name="website" tabindex="-1" autocomplete="off">
          </div>
          <NuxtTurnstile v-if="site?.turnstileSiteKey" ref="turnstileWidget" v-model="turnstileToken" :site-key="site.turnstileSiteKey" />
          <p v-if="paid && !free.service.canPayByCard" class="text-sm text-amber-700 dark:text-amber-400">Online payment isn't available right now, so this can't be booked here.</p>
          <p v-if="errorMessage" class="text-sm text-red-600 dark:text-red-400" role="alert">{{ errorMessage }}</p>
          <UButton type="submit" :loading="sending" :disabled="paid && !free.service.canPayByCard">
            {{ paid ? `Pay ${priceText} and ${free.service.approval ? 'request' : 'book'} ${timeLabel(chosenTime, day)}` : `${free.service.approval ? 'Request' : 'Book'} ${timeLabel(chosenTime, day)}` }}
          </UButton>
          <p v-if="cancelNote" class="text-xs opacity-70">{{ cancelNote }}</p>
          <p class="text-xs opacity-70">
            No account needed.
            <NuxtLink to="/booking/my" class="underline">My bookings</NuxtLink>
          </p>
        </form>
      </template>
    </template>
  </div>
</template>

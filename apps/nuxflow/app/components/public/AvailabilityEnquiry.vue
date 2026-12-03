<script setup lang="ts">
// The Availability calendar block's enquiry form (CanvasHost.availabilityEnquiry): the nights
// the visitor picked on the calendar, plus their details. Posts to /_nuxflow/availability
// (`action: 'enquire'`, server/utils/stay-enquiry.ts). Nothing is booked: it goes to the
// owner's Inbox and they reply.

const props = defineProps<{
  block: string
  arrive: string
  leave: string
  nights: number
  maxGuests: number
  /** The dates as the calendar shows them, e.g. "Fri 12 Jul to Mon 15 Jul". */
  datesText: string
}>()
const emit = defineEmits<{ cancel: []; sent: [] }>()

const { data: site } = usePublicSite()
const uid = useId()

const name = ref('')
const email = ref('')
const phone = ref('')
const guests = ref(Math.min(2, props.maxGuests))
const message = ref('')
const website = ref('')
const { token: turnstileToken, widget: turnstileWidget, reset: resetTurnstile } = useTurnstileWidget()
const sending = ref(false)
const errorMessage = ref('')
const sent = ref(false)

const guestOptions = computed(() => Array.from({ length: props.maxGuests }, (_, i) => ({ label: String(i + 1), value: i + 1 })))

async function submit() {
  errorMessage.value = ''
  sending.value = true
  try {
    await $fetch<{ sent: true }>('/_nuxflow/availability', {
      method: 'POST',
      body: {
        action: 'enquire',
        path: window.location.pathname.replace(/^\/+|\/+$/g, ''),
        block: props.block,
        arrive: props.arrive,
        leave: props.leave,
        guests: guests.value,
        name: name.value,
        email: email.value,
        phone: phone.value || undefined,
        message: message.value || undefined,
        website: website.value || undefined,
        turnstileToken: turnstileToken.value || undefined,
      },
    })
    sent.value = true
    emit('sent')
  }
  catch (e: unknown) {
    errorMessage.value = getErrorMessage(e, 'Something went wrong. Please try again.')
  }
  finally {
    sending.value = false
    resetTurnstile()
  }
}
</script>

<template>
  <div class="canvas-availability-enquiry mx-auto mt-8 max-w-xl rounded-xl border border-current/15 p-5 text-left">
    <div v-if="sent" class="space-y-2 text-center" role="status">
      <p class="font-semibold">Thank you, your enquiry has been sent</p>
      <p class="text-sm opacity-80">{{ datesText }}. We'll reply to {{ email }} as soon as we can.</p>
    </div>
    <form v-else class="space-y-4" @submit.prevent="submit">
      <div class="flex flex-wrap items-baseline justify-between gap-2">
        <p class="font-semibold">{{ datesText }} · {{ nights }} {{ nights === 1 ? 'night' : 'nights' }}</p>
        <button type="button" class="text-sm underline opacity-80" @click="emit('cancel')">Change dates</button>
      </div>
      <div class="grid gap-3 sm:grid-cols-2">
        <UFormField label="Your name" :name="`${uid}-name`" required>
          <UInput v-model="name" required maxlength="100" autocomplete="name" class="w-full" />
        </UFormField>
        <UFormField label="Email" :name="`${uid}-email`" required>
          <UInput v-model="email" type="email" required maxlength="254" autocomplete="email" class="w-full" />
        </UFormField>
        <UFormField label="Phone" :name="`${uid}-phone`" hint="Optional">
          <UInput v-model="phone" type="tel" maxlength="40" autocomplete="tel" class="w-full" />
        </UFormField>
        <UFormField label="Guests" :name="`${uid}-guests`" required>
          <USelect v-model="guests" :items="guestOptions" class="w-full" />
        </UFormField>
      </div>
      <UFormField label="Message" :name="`${uid}-message`" hint="Optional">
        <UTextarea v-model="message" :rows="3" maxlength="2000" class="w-full" placeholder="Anything you'd like to ask or tell us" />
      </UFormField>
      <div class="absolute -left-[9999px] w-px h-px overflow-hidden" aria-hidden="true">
        <label :for="`${uid}-website`">Website</label>
        <input :id="`${uid}-website`" v-model="website" type="text" name="website" tabindex="-1" autocomplete="off">
      </div>
      <NuxtTurnstile v-if="site?.turnstileSiteKey" ref="turnstileWidget" v-model="turnstileToken" :site-key="site.turnstileSiteKey" />
      <p v-if="errorMessage" class="text-sm text-red-600 dark:text-red-400" role="alert">{{ errorMessage }}</p>
      <UButton type="submit" :loading="sending">Send enquiry</UButton>
      <p class="text-xs opacity-70">This is an enquiry, not a booking: we'll confirm availability and the price by email.</p>
    </form>
  </div>
</template>

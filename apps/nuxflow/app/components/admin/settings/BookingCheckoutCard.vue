<script setup lang="ts">
import type { SiteSettingsResponse } from '#shared/lib/site-settings-types'
import { BOOKING_CHECKOUT_KEY, parseBookingCheckout, type BookingCheckoutSettings } from '#shared/lib/booking-checkout'

// Settings → Payments → Bookings and class passes: discount codes and Stripe Tax on the card
// checkout for a paid class place or a class pass. One JSON setting (`bookings.checkout`),
// saved on its own — never by the shared Settings save, so its defaults are only written when
// someone saves this card.

const { run, isRunning } = useAdminAction()
const { data, error, refresh } = await useFetch<SiteSettingsResponse>('/api/v1/settings')
const form = reactive<BookingCheckoutSettings>(parseBookingCheckout(null))
watch(() => data.value?.settings[BOOKING_CHECKOUT_KEY], v => Object.assign(form, parseBookingCheckout(v)), { immediate: true })

async function save() {
  await run(async () => {
    await $fetch<Record<string, unknown>>('/api/v1/settings', { method: 'PATCH', body: { settings: { [BOOKING_CHECKOUT_KEY]: { ...form } } } })
    await refresh()
  }, { successTitle: 'Booking checkout saved', errorTitle: 'Couldn\'t save the booking checkout', key: 'save' })
}
</script>

<template>
  <UCard data-testid="booking-checkout-card">
    <template #header>
      <p class="text-sm font-semibold text-gray-900 dark:text-white">Bookings and class passes</p>
      <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">How the Stripe card checkout works for paid class places and class passes.</p>
    </template>
    <p v-if="error" class="text-sm text-red-500">{{ getErrorMessage(error, 'Could not load the booking checkout settings') }}</p>
    <div v-else class="space-y-4">
      <div class="flex items-start justify-between gap-4">
        <div>
          <p class="text-sm font-medium text-gray-900 dark:text-white">Discount codes</p>
          <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
            Customers can type a code on Stripe's payment page. Make the codes in your Stripe dashboard
            (Product catalogue → Coupons). The code and what came off show on the attendee and pass lists.
            A 100% code still books the place or gives the pass.
          </p>
        </div>
        <USwitch v-model="form.discountCodes" data-testid="booking-discount-codes" />
      </div>
      <div class="flex items-start justify-between gap-4">
        <div>
          <p class="text-sm font-medium text-gray-900 dark:text-white">Stripe Tax</p>
          <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
            Stripe works out the tax from the customer's billing address, which it then asks for.
            Turn Stripe Tax on in your Stripe dashboard first, or checkouts will fail.
          </p>
        </div>
        <USwitch v-model="form.stripeTax" data-testid="booking-stripe-tax" />
      </div>
      <div v-if="form.stripeTax" class="flex items-start justify-between gap-4">
        <div>
          <p class="text-sm font-medium text-gray-900 dark:text-white">Prices include tax</p>
          <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
            On: the price you set is what they pay, tax included. Off: tax is added on top.
          </p>
        </div>
        <USwitch v-model="form.pricesIncludeTax" />
      </div>
    </div>
    <template #footer>
      <div class="flex justify-end">
        <UButton :loading="isRunning('save')" :disabled="!!error" data-testid="booking-checkout-save" @click="save">Save</UButton>
      </div>
    </template>
  </UCard>
</template>

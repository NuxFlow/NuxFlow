<script setup lang="ts">
import type { CustomerOrder } from '#shared/lib/shop-types'
// A customer's order as their signed link shows it: on the thank-you page and the order page.
const props = defineProps<{ order: CustomerOrder }>()

const address = computed(() => {
  const a = props.order.shippingAddress
  return a ? [a.name, a.line1, a.line2, a.city, a.state, a.postalCode, a.country].filter(Boolean) : []
})
</script>

<template>
  <div class="space-y-6 text-left">
    <ul class="divide-y divide-gray-200 dark:divide-gray-800 border-y border-gray-200 dark:border-gray-800">
      <li v-for="line in order.lines" :key="line.id" class="py-3 space-y-2">
        <div class="flex justify-between gap-3">
          <span>{{ line.quantity }} × {{ line.name }}<span v-if="line.description" class="text-gray-500"> ({{ line.description }})</span></span>
          <span class="font-medium">{{ line.total }}</span>
        </div>
        <div v-if="line.download" class="flex flex-wrap items-center gap-3">
          <UButton v-if="line.download.available" :href="line.download.url" size="sm" icon="i-lucide-download" external>Download</UButton>
          <span class="text-xs text-gray-500">
            <template v-if="line.download.available">{{ line.download.left === 1 ? '1 download left' : `${line.download.left} downloads left` }}, until {{ formatDate(line.download.expiresAt) }}</template>
            <template v-else>This download has run out. Contact the shop if you still need it.</template>
          </span>
        </div>
      </li>
    </ul>
    <dl class="text-sm space-y-1">
      <div class="flex justify-between"><dt>Subtotal</dt><dd>{{ order.subtotal }}</dd></div>
      <div v-if="order.discount" class="flex justify-between"><dt>{{ order.discount.label }}</dt><dd>{{ order.discount.amount }}</dd></div>
      <div v-if="order.shipping" class="flex justify-between"><dt>Delivery<template v-if="order.deliveryMethod"> ({{ order.deliveryMethod }})</template></dt><dd>{{ order.shipping }}</dd></div>
      <div v-if="order.tax" class="flex justify-between"><dt>Tax</dt><dd>{{ order.tax }}</dd></div>
      <div class="flex justify-between font-semibold"><dt>Total</dt><dd>{{ order.total }}</dd></div>
      <div v-if="order.refunded" class="flex justify-between text-gray-500"><dt>Refunded</dt><dd>{{ order.refunded }}</dd></div>
    </dl>
    <div v-if="order.collection" class="text-sm">
      <p class="font-medium">{{ order.collection.label }}: {{ order.collection.when }}</p>
      <p v-if="order.collection.instructions" class="text-gray-600 dark:text-gray-400 whitespace-pre-line">{{ order.collection.instructions }}</p>
    </div>
    <div v-if="order.phone" class="text-sm">
      <p class="font-medium">Phone</p>
      <p class="text-gray-600 dark:text-gray-400">{{ order.phone }}</p>
    </div>
    <div v-if="order.downloadConsent" class="text-sm">
      <p class="font-medium">Downloads</p>
      <p class="text-gray-600 dark:text-gray-400">At checkout you ticked: “{{ order.downloadConsent }}”</p>
    </div>
    <div v-if="order.note" class="text-sm">
      <p class="font-medium">Your note</p>
      <p class="text-gray-600 dark:text-gray-400 whitespace-pre-line">{{ order.note }}</p>
    </div>
    <div v-if="address.length" class="text-sm">
      <p class="font-medium">Posting to</p>
      <p class="text-gray-600 dark:text-gray-400">{{ address.join(', ') }}</p>
    </div>
    <div v-if="order.fulfilled" class="text-sm">
      <p class="font-medium">{{ order.fulfilled.kind === 'collected' ? 'Collected' : 'Sent' }} {{ order.fulfilled.when }}</p>
      <p v-if="order.fulfilled.trackingNumber" class="text-gray-600 dark:text-gray-400">Tracking number {{ order.fulfilled.trackingNumber }}</p>
      <a v-if="order.fulfilled.trackingUrl" :href="order.fulfilled.trackingUrl" target="_blank" rel="noopener noreferrer" class="underline">Track your parcel</a>
    </div>
    <div class="text-xs text-gray-500 space-y-0.5 border-t border-gray-200 dark:border-gray-800 pt-3">
      <p>Sold by {{ order.seller.name }}<template v-if="order.seller.address">, {{ order.seller.address }}</template></p>
      <p v-if="order.seller.vatNumber">VAT number {{ order.seller.vatNumber }}</p>
      <p v-if="order.seller.companyNumber">Company number {{ order.seller.companyNumber }}</p>
      <p v-if="order.seller.email || order.seller.phone">Questions: {{ [order.seller.email, order.seller.phone].filter(Boolean).join(' · ') }}</p>
      <p v-if="order.seller.returnsUrl"><a :href="order.seller.returnsUrl" class="underline">Returns and cancellations</a></p>
    </div>
  </div>
</template>

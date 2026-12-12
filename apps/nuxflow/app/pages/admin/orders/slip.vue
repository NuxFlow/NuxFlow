<script setup lang="ts">
import { formatCollectAt } from '#shared/lib/shop-collection'
import type { AdminOrderDetail } from '#shared/lib/shop-types'

// A packing slip for one order: printed and put in the parcel. No prices (it may be a gift).
definePageMeta({ layout: false, middleware: ['auth'] })

const route = useRoute()
const id = computed(() => typeof route.query.id === 'string' ? route.query.id : '')
const { data: site } = usePublicSite({ server: false })
const { data, error } = useFetch<AdminOrderDetail>('/api/v1/orders', {
  query: computed(() => ({ id: id.value })),
  server: false,
  immediate: Boolean(id.value),
})

useHead({ title: computed(() => data.value ? `Packing slip #${data.value.order.number}` : 'Packing slip') })

const toPack = computed(() => (data.value?.lines ?? []).filter(l => l.kind === 'product' && !l.isDigital))
const address = computed(() => {
  const a = data.value?.order.shippingAddress
  return a ? [a.name, a.line1, a.line2, a.city, a.state, a.postalCode, a.country].filter((p): p is string => Boolean(p)) : []
})

function printSlip() {
  window.print()
}
</script>

<template>
  <div class="min-h-screen bg-white text-black p-8 print:p-0">
    <div class="max-w-2xl mx-auto space-y-6">
      <div class="flex items-center justify-between print:hidden">
        <UButton to="/admin/orders" variant="ghost" color="neutral" icon="i-lucide-arrow-left">Back to orders</UButton>
        <UButton v-if="data" icon="i-lucide-printer" @click="printSlip">Print</UButton>
      </div>
      <p v-if="!id || error" class="text-sm">{{ error ? getErrorMessage(error, 'Could not load this order.') : 'No order chosen.' }}</p>
      <template v-else-if="data">
        <div class="flex justify-between gap-6 border-b border-gray-300 pb-4">
          <div>
            <p class="text-xl font-semibold">{{ site?.name }}</p>
            <p class="text-sm text-gray-600">Packing slip</p>
          </div>
          <div class="text-right text-sm">
            <p class="font-semibold">Order #{{ data.order.number }}</p>
            <p>{{ formatLocalDate(data.order.paidAt ?? data.order.createdAt) }}</p>
          </div>
        </div>

        <div class="text-sm">
          <template v-if="data.order.fulfilment === 'collect'">
            <p class="font-semibold">For collection by</p>
            <p>{{ data.order.name || data.order.email }}</p>
            <p v-if="data.order.collectAt">{{ formatCollectAt(data.order.collectAt) }}</p>
          </template>
          <template v-else>
            <p class="font-semibold">Deliver to<span v-if="data.order.deliveryMethod" class="font-normal text-gray-600"> ({{ data.order.deliveryMethod }})</span></p>
            <p v-for="(part, i) in address" :key="i">{{ part }}</p>
            <p v-if="!address.length" class="text-gray-500">No delivery address provided.</p>
          </template>
        </div>

        <div v-if="data.order.customerNote" class="text-sm border border-gray-300 p-3">
          <p class="font-semibold">Note from the customer</p>
          <p class="whitespace-pre-line">{{ data.order.customerNote }}</p>
        </div>

        <table class="w-full text-sm border-collapse">
          <thead>
            <tr class="border-b border-gray-300 text-left">
              <th class="py-2 w-20">Qty</th>
              <th class="py-2">Item</th>
              <th v-if="toPack.some(l => l.sku)" class="py-2 w-32">SKU</th>
              <th class="py-2 w-10 print:table-cell hidden" aria-label="Packed" />
            </tr>
          </thead>
          <tbody>
            <tr v-for="line in toPack" :key="line.id" class="border-b border-gray-200">
              <td class="py-2">{{ line.quantity }}</td>
              <td class="py-2">{{ line.name }}<span v-if="line.description" class="text-gray-600"> · {{ line.description }}</span></td>
              <td v-if="toPack.some(l => l.sku)" class="py-2 font-mono text-sm">{{ line.sku || '' }}</td>
              <td class="py-2 print:table-cell hidden"><span class="inline-block w-4 h-4 border border-gray-500" /></td>
            </tr>
          </tbody>
        </table>

        <p class="text-sm text-gray-600">Thank you for your order.</p>
      </template>
    </div>
  </div>
</template>

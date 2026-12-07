<script setup lang="ts">
import type { CustomerOrder } from '#shared/lib/shop-types'

// A customer's own order, from the link in their receipt. No account needed: the link's
// token is the proof.
useSeoMeta({ title: 'Your order', robots: 'noindex,nofollow' })

const route = useRoute()
const hasOrderQuery = computed(() => Boolean(route.query.order && route.query.token))
const { data, error } = await useFetch<{ order?: CustomerOrder }>('/api/public/shop', {
  query: computed(() => ({ order: route.query.order, token: route.query.token })),
  server: false,
  immediate: hasOrderQuery.value,
})
</script>

<template>
  <div class="max-w-xl mx-auto px-4 py-16 space-y-6">
    <template v-if="!hasOrderQuery || error || (data && !data.order)">
      <UAlert color="error" variant="soft" icon="i-lucide-circle-alert" title="We couldn't find this order" description="The link may be incomplete. Use the button in your receipt email." />
      <NuxtLink to="/" class="inline-block text-sm underline opacity-80">Back to home</NuxtLink>
    </template>
    <template v-else-if="data?.order">
      <h1 class="text-2xl font-bold">Order #{{ data.order.number }}</h1>
      <p v-if="data.order.status === 'refunded'" class="text-sm text-gray-500">This order was refunded.</p>
      <p v-else-if="data.order.paidAt" class="text-sm text-gray-500">Paid on {{ formatDate(data.order.paidAt) }}.</p>
      <ShopOrderSummary :order="data.order" />
      <NuxtLink to="/booking/my" class="inline-block text-sm underline opacity-80">See all my orders</NuxtLink>
    </template>
    <p v-else class="text-gray-500">Loading…</p>
  </div>
</template>

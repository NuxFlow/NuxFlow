<script setup lang="ts">
import type { AdminOrder } from '#shared/lib/shop-types'

// Admin → Orders: marking a paid order as sent (with tracking) or collected, and its packing slip.
const props = defineProps<{ order: AdminOrder }>()
const emit = defineEmits<{ changed: [] }>()

const { run, isRunning } = useAdminAction()
const form = reactive({ trackingNumber: '', trackingUrl: '', notify: true })
const editing = ref(false)
const collect = computed(() => props.order.fulfilment === 'collect')

watch(() => props.order, (o) => {
  form.trackingNumber = o.trackingNumber ?? ''
  form.trackingUrl = o.trackingUrl ?? ''
  form.notify = Boolean(o.email) && !o.fulfilledAt
  editing.value = false
}, { immediate: true })

async function markSent() {
  const o = props.order
  await run(async () => {
    const result = await $fetch<{ emailed: boolean; emailError?: string }, string>('/api/v1/orders', {
      method: 'POST',
      body: { action: 'mark-sent', id: o.id, trackingNumber: form.trackingNumber || null, trackingUrl: form.trackingUrl || null, notify: form.notify },
    })
    emit('changed')
    return result
  }, {
    key: 'mark-sent',
    successTitle: (r) => {
      if (collect.value) return 'Marked as collected'
      if (r.emailError) return `Marked as sent, but the email didn't go: ${r.emailError}`
      if (r.emailed) return `Marked as sent and ${o.email} told`
      return o.fulfilledAt ? 'Tracking updated' : 'Marked as sent'
    },
    errorTitle: 'Couldn\'t mark the order',
  })
}

async function unmarkSent() {
  await run(async () => {
    await $fetch<Record<string, unknown>, string>('/api/v1/orders', { method: 'POST', body: { action: 'unmark-sent', id: props.order.id } })
    emit('changed')
  }, { key: 'unmark-sent', successTitle: 'Marked as not sent', errorTitle: 'Couldn\'t undo' })
}
</script>

<template>
  <div class="space-y-2 rounded-lg border border-default p-3">
    <div class="flex items-center justify-between gap-2">
      <p class="text-sm font-medium">{{ collect ? 'Collection' : 'Sending' }}</p>
      <UButton size="xs" variant="link" icon="i-lucide-printer" :to="`/admin/orders/slip?id=${encodeURIComponent(order.id)}`" target="_blank">Packing slip</UButton>
    </div>
    <template v-if="order.fulfilledAt && !editing">
      <p class="text-sm text-gray-600 dark:text-gray-400">{{ collect ? 'Collected' : 'Sent' }} {{ formatLocalDateTime(order.fulfilledAt) }}</p>
      <p v-if="order.trackingNumber" class="text-sm text-gray-600 dark:text-gray-400">Tracking: {{ order.trackingNumber }}</p>
      <a v-if="order.trackingUrl" :href="order.trackingUrl" target="_blank" rel="noopener noreferrer" class="text-sm underline break-all">{{ order.trackingUrl }}</a>
      <div class="flex gap-2">
        <UButton v-if="!collect" size="xs" variant="outline" color="neutral" @click="editing = true">Change tracking</UButton>
        <UButton size="xs" variant="outline" color="neutral" :loading="isRunning('unmark-sent')" @click="unmarkSent">Undo</UButton>
      </div>
    </template>
    <template v-else-if="collect">
      <p class="text-sm text-gray-500">Mark it when the customer has picked it up.</p>
      <UButton size="xs" icon="i-lucide-package-check" :loading="isRunning('mark-sent')" @click="markSent">Mark as collected</UButton>
    </template>
    <form v-else class="space-y-2" @submit.prevent="markSent">
      <UFormField label="Tracking number" hint="Optional"><UInput v-model="form.trackingNumber" maxlength="100" class="w-full" /></UFormField>
      <UFormField label="Tracking link" hint="Optional, from the courier"><UInput v-model="form.trackingUrl" type="url" maxlength="500" placeholder="https://" class="w-full" /></UFormField>
      <UCheckbox v-if="order.email" v-model="form.notify" :label="`Email ${order.email} that it's on its way`" />
      <div class="flex gap-2">
        <UButton type="submit" size="xs" icon="i-lucide-truck" :loading="isRunning('mark-sent')">{{ order.fulfilledAt ? 'Save tracking' : 'Mark as sent' }}</UButton>
        <UButton v-if="editing" size="xs" variant="outline" color="neutral" @click="editing = false">Cancel</UButton>
      </div>
    </form>
  </div>
</template>

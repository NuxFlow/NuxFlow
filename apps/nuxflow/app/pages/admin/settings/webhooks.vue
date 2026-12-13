<script setup lang="ts">
import type { PluginHookEvent } from '#shared/lib/plugin-permissions'
import type { OutgoingWebhookCreateResponse, OutgoingWebhookSummary, OutgoingWebhooksResponse, OutgoingWebhookTestResult } from '#shared/lib/webhook-types'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Webhooks' })

const { data, error, refresh } = await useFetch<OutgoingWebhooksResponse>('/api/v1/webhooks')
const { run, isRunning, toast } = useAdminAction()
const { confirm } = useConfirm()

const isModalOpen = ref(false)
const editingId = ref<string | null>(null)
const formError = ref('')
const revealedSecret = ref<{ id: string; name: string; secret: string } | null>(null)
const copiedSecret = ref(false)

const form = reactive({
  name: '',
  url: '',
  events: [] as PluginHookEvent[],
  enabled: true,
})

function openCreate() {
  editingId.value = null
  formError.value = ''
  form.name = ''
  form.url = ''
  form.events = ['content.published']
  form.enabled = true
  isModalOpen.value = true
}

function openEdit(w: OutgoingWebhookSummary) {
  editingId.value = w.id
  formError.value = ''
  form.name = w.name
  form.url = w.url
  form.events = [...w.events]
  form.enabled = w.enabled
  isModalOpen.value = true
}

function toggleEvent(key: PluginHookEvent, checked: boolean) {
  if (checked) {
    if (!form.events.includes(key)) form.events = [...form.events, key]
  }
  else {
    form.events = form.events.filter(e => e !== key)
  }
}

async function saveWebhook() {
  formError.value = ''
  const payload = {
    name: form.name.trim(),
    url: form.url.trim(),
    events: form.events,
    enabled: form.enabled,
  }
  if (editingId.value) {
    const url = `/api/v1/webhooks/${editingId.value}`
    await run(async () => {
      try {
        await $fetch(url, { method: 'PATCH', body: payload })
        isModalOpen.value = false
        await refresh()
      }
      catch (err) {
        formError.value = getErrorMessage(err, "Couldn't update webhook")
        throw err
      }
    }, { successTitle: 'Webhook updated', errorTitle: "Couldn't update webhook", key: 'save' })
  }
  else {
    await run(async () => {
      try {
        const res = await $fetch<OutgoingWebhookCreateResponse>('/api/v1/webhooks', { method: 'POST', body: payload })
        isModalOpen.value = false
        revealedSecret.value = { id: res.webhook.id, name: res.webhook.name, secret: res.secret }
        copiedSecret.value = false
        await refresh()
      }
      catch (err) {
        formError.value = getErrorMessage(err, "Couldn't create webhook")
        throw err
      }
    }, { successTitle: 'Webhook created', errorTitle: "Couldn't create webhook", key: 'save' })
  }
}

async function toggleEnabled(w: OutgoingWebhookSummary, enabled: boolean) {
  const url = `/api/v1/webhooks/${w.id}`
  await run(async () => {
    await $fetch(url, { method: 'PATCH', body: { enabled } })
    await refresh()
  }, { successTitle: enabled ? 'Webhook enabled' : 'Webhook paused', errorTitle: "Couldn't update webhook", key: `toggle:${w.id}` })
}

async function rotateSecret(w: OutgoingWebhookSummary) {
  const ok = await confirm({
    title: `Rotate signing secret for "${w.name}"?`,
    description: 'The old secret stops working immediately. Update the secret in Zapier, Make, or your receiver.',
    confirmLabel: 'Rotate secret',
    color: 'warning',
  })
  if (!ok) return
  const url = `/api/v1/webhooks/${w.id}`
  await run(async () => {
    const res = await $fetch<{ webhook: OutgoingWebhookSummary; secret?: string }>(url, { method: 'PATCH', body: { rotateSecret: true } })
    if (res.secret) {
      revealedSecret.value = { id: res.webhook.id, name: res.webhook.name, secret: res.secret }
      copiedSecret.value = false
    }
    await refresh()
  }, { successTitle: 'Signing secret rotated', errorTitle: "Couldn't rotate secret", key: `rotate:${w.id}` })
}

async function sendTest(w: OutgoingWebhookSummary) {
  const url = `/api/v1/webhooks/${w.id}/test`
  const res = await run(
    () => $fetch<OutgoingWebhookTestResult>(url, { method: 'POST' }),
    { errorTitle: 'Test ping failed', key: `test:${w.id}` },
  )
  await refresh()
  if (res) {
    toast.add({
      title: res.ok ? `Test ping succeeded (HTTP ${res.status})` : `Test ping failed: ${res.error ?? 'Unknown error'}`,
      color: res.ok ? 'success' : 'error',
    })
  }
}

async function deleteWebhook(w: OutgoingWebhookSummary) {
  const ok = await confirm({
    title: `Delete webhook "${w.name}"?`,
    description: 'Events will stop being sent to this URL immediately.',
    confirmLabel: 'Delete',
    color: 'error',
  })
  if (!ok) return
  const url = `/api/v1/webhooks/${w.id}`
  await run(async () => {
    await $fetch(url, { method: 'DELETE' })
    if (revealedSecret.value?.id === w.id) revealedSecret.value = null
    await refresh()
  }, { successTitle: 'Webhook deleted', errorTitle: "Couldn't delete webhook", key: `delete:${w.id}` })
}

async function copySecret() {
  if (!revealedSecret.value) return
  try {
    await navigator.clipboard.writeText(revealedSecret.value.secret)
    copiedSecret.value = true
  }
  catch {
    toast.add({ title: 'Could not copy — select the secret instead', color: 'warning' })
  }
}
</script>

<template>
  <AdminPage
    title="Webhooks"
    description="Send real-time HTTP events to Zapier, Make, n8n, or your own backend without writing a plugin."
    width="default"
  >
    <template #actions>
      <UButton icon="i-lucide-plus" @click="openCreate">New webhook</UButton>
    </template>

    <UAlert
      v-if="error"
      color="error"
      variant="soft"
      icon="i-lucide-circle-alert"
      :description="getErrorMessage(error, 'Could not load webhooks')"
    />

    <UAlert
      v-if="revealedSecret"
      color="warning"
      variant="soft"
      icon="i-lucide-key-round"
      :title="`Signing secret for ${revealedSecret.name} — copy it now`"
      :close="true"
      @update:open="revealedSecret = null"
    >
      <template #description>
        <div class="space-y-2 mt-1">
          <p class="text-xs">
            This secret is only shown once. Verify deliveries by computing HMAC-SHA256 of <code>&lt;timestamp&gt;.&lt;raw_body&gt;</code> and comparing with the <code>v1=</code> signature in <code>X-NuxFlow-Signature</code>.
          </p>
          <div class="flex items-center gap-2">
            <UInput :model-value="revealedSecret.secret" readonly class="flex-1 font-mono text-xs" />
            <UButton size="xs" variant="soft" :icon="copiedSecret ? 'i-lucide-check' : 'i-lucide-copy'" @click="copySecret">
              {{ copiedSecret ? 'Copied' : 'Copy' }}
            </UButton>
          </div>
        </div>
      </template>
    </UAlert>

    <div v-if="data && data.webhooks.length" class="space-y-3">
      <UCard v-for="w in data.webhooks" :key="w.id">
        <div class="flex flex-wrap items-start justify-between gap-4">
          <div class="space-y-1.5 min-w-0 flex-1">
            <div class="flex flex-wrap items-center gap-2">
              <h2 class="font-semibold text-gray-900 dark:text-white">{{ w.name }}</h2>
              <UBadge :color="w.enabled ? 'success' : 'neutral'" variant="soft" size="xs">
                {{ w.enabled ? 'Active' : 'Paused' }}
              </UBadge>
              <UBadge
                v-if="w.lastStatus !== null"
                :color="w.lastStatus >= 200 && w.lastStatus < 300 ? 'success' : 'error'"
                variant="outline"
                size="xs"
              >
                Last: HTTP {{ w.lastStatus }}
              </UBadge>
              <UBadge v-else-if="w.lastError" color="error" variant="outline" size="xs">
                Last failed
              </UBadge>
            </div>
            <p class="text-xs font-mono text-gray-500 break-all">{{ w.url }}</p>
            <div class="flex flex-wrap gap-1 pt-1">
              <UBadge v-for="ev in w.events" :key="ev" color="neutral" variant="subtle" size="xs">
                {{ ev }}
              </UBadge>
            </div>
            <p v-if="w.lastDeliveryAt" class="text-xs text-gray-400">
              Last delivery: {{ formatLocalDate(w.lastDeliveryAt) }}
              <span v-if="w.lastError" class="text-red-500"> · {{ w.lastError }}</span>
            </p>
          </div>

          <div class="flex items-center gap-1.5 shrink-0">
            <USwitch
              :model-value="w.enabled"
              :disabled="isRunning(`toggle:${w.id}`)"
              :aria-label="`Toggle ${w.name}`"
              @update:model-value="(val: boolean) => toggleEnabled(w, val)"
            />
            <UButton
              variant="soft"
              size="xs"
              icon="i-lucide-send"
              :loading="isRunning(`test:${w.id}`)"
              @click="sendTest(w)"
            >
              Test
            </UButton>
            <UButton variant="ghost" size="xs" icon="i-lucide-pencil" :aria-label="`Edit ${w.name}`" @click="openEdit(w)" />
            <UButton variant="ghost" size="xs" icon="i-lucide-refresh-cw" title="Rotate signing secret" :aria-label="`Rotate secret for ${w.name}`" @click="rotateSecret(w)" />
            <UButton variant="ghost" color="error" size="xs" icon="i-lucide-trash-2" :aria-label="`Delete ${w.name}`" @click="deleteWebhook(w)" />
          </div>
        </div>
        <details v-if="w.recent.length" class="mt-3 text-xs" data-testid="webhook-recent">
          <summary class="cursor-pointer text-gray-500 hover:text-gray-700 dark:hover:text-gray-300">
            Recent deliveries ({{ w.recent.length }})
          </summary>
          <ul class="mt-2 divide-y divide-gray-100 dark:divide-gray-800">
            <li v-for="r in w.recent" :key="`${r.deliveryId}-${r.at}`" class="flex flex-wrap items-center gap-x-3 gap-y-0.5 py-1.5">
              <span class="text-gray-400 tabular-nums">{{ formatLocalDateTime(r.at) }}</span>
              <span class="font-mono">{{ r.event }}</span>
              <span v-if="r.status !== null" :class="r.status >= 200 && r.status < 300 ? 'text-green-600 dark:text-green-400' : 'text-red-500'">HTTP {{ r.status }}</span>
              <span v-else class="text-red-500">{{ r.error || 'No answer' }}</span>
              <span v-if="r.attempts > 1" class="text-gray-400">tried twice</span>
            </li>
          </ul>
          <p class="mt-1 text-gray-400">
            A delivery that gets no answer or a server error is sent once more a couple of seconds later, with the same X-NuxFlow-Delivery id. What was sent isn't kept.
          </p>
        </details>
      </UCard>
    </div>

    <UCard v-else-if="data">
      <div class="py-8 text-center space-y-2">
        <UIcon name="i-lucide-webhook" class="size-8 mx-auto text-gray-400" />
        <p class="text-sm font-medium text-gray-900 dark:text-white">No outgoing webhooks yet</p>
        <p class="text-xs text-gray-500 max-w-md mx-auto">
          Connect NuxFlow to Zapier, Make, Slack, or your own server when pages are published, forms are submitted, or orders are paid.
        </p>
        <UButton size="sm" icon="i-lucide-plus" class="mt-2" @click="openCreate">Create your first webhook</UButton>
      </div>
    </UCard>

    <UModal v-model:open="isModalOpen" :title="editingId ? 'Edit webhook' : 'New outgoing webhook'">
      <template #body>
        <div class="space-y-4">
          <UAlert
            v-if="formError"
            color="error"
            variant="soft"
            icon="i-lucide-circle-alert"
            :description="formError"
          />
          <UFormField label="Name" required>
            <UInput v-model="form.name" placeholder="e.g. Zapier — New Orders" class="w-full" />
          </UFormField>
          <UFormField label="Endpoint URL" required help="Must be a public http(s) URL. Signed with HMAC-SHA256 in X-NuxFlow-Signature.">
            <UInput v-model="form.url" placeholder="https://hooks.zapier.com/hooks/catch/…" class="w-full" />
          </UFormField>
          <UFormField label="Events to send" required>
            <div class="space-y-2 max-h-60 overflow-y-auto border border-gray-200 dark:border-gray-800 rounded-lg p-3">
              <label
                v-for="ev in data?.events ?? []"
                :key="ev.key"
                class="flex items-start gap-2.5 text-sm cursor-pointer"
              >
                <UCheckbox
                  :model-value="form.events.includes(ev.key)"
                  @update:model-value="(val: boolean | 'indeterminate') => toggleEvent(ev.key, val === true)"
                />
                <span class="leading-tight">
                  <span class="font-mono text-xs text-gray-900 dark:text-white">{{ ev.key }}</span>
                  <span class="block text-xs text-gray-500">{{ ev.description }}</span>
                </span>
              </label>
            </div>
          </UFormField>
        </div>
      </template>
      <template #footer>
        <UButton variant="ghost" @click="isModalOpen = false">Cancel</UButton>
        <UButton :loading="isRunning('save')" :disabled="!form.name.trim() || !form.url.trim() || !form.events.length" @click="saveWebhook">
          {{ editingId ? 'Save changes' : 'Create webhook' }}
        </UButton>
      </template>
    </UModal>
  </AdminPage>
</template>

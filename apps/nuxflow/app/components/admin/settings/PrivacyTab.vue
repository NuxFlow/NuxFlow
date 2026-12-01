<script setup lang="ts">
import type { SiteSettingsResponse } from '#shared/lib/site-settings-types'
import { DEFAULT_PRIVACY_SETTINGS, PRIVACY_LIMITS, PRIVACY_SETTINGS_KEY, parsePrivacySettings } from '#shared/lib/privacy-settings'

const { run, isRunning, toast } = useAdminAction()
const { data, error, refresh } = await useFetch<SiteSettingsResponse>('/api/v1/settings')

const form = reactive({ ...DEFAULT_PRIVACY_SETTINGS })
watch(() => data.value?.settings[PRIVACY_SETTINGS_KEY], (v) => {
  if (data.value) Object.assign(form, parsePrivacySettings(v))
}, { immediate: true })

async function saveSettings() {
  await run(async () => {
    await $fetch<Record<string, unknown>>('/api/v1/settings', {
      method: 'PATCH',
      body: { settings: { [PRIVACY_SETTINGS_KEY]: { ...form } } },
    })
    await refresh()
  }, { key: 'save-privacy', successTitle: 'Privacy settings saved', errorTitle: "Couldn't save privacy settings" })
}

// ── DSAR (Lookup, Export, Erase) ───────────────────────────────────────────
interface DsarLookup {
  email: string
  exportedAt: string
  counts: {
    siteRoles: number
    comments: number
    formSubmissions: number
    mailingList: number
    eventRsvps: number
    appointments: number
    classPasses: number
    orders: number
    chatConversations: number
    inboxMessages: number
  }
  warnings: {
    activePaidRsvps: number
    activePaidAppointments: number
    activePaidPasses: number
    staffRole: string | null
  }
}

const dsarEmail = ref('')
const dsarResult = ref<DsarLookup | null>(null)
const dsarError = ref('')
const eraseModalOpen = ref(false)
const anonymizeOrders = ref(false)
const eraseConfirmText = ref('')
const eraseSummary = ref<string | null>(null)

const dsarTotalCount = computed(() => {
  if (!dsarResult.value) return 0
  return Object.values(dsarResult.value.counts).reduce((a, b) => a + b, 0)
})

const dsarExportUrl = computed(() =>
  dsarResult.value ? `/_nuxflow/privacy?action=dsar-export&email=${encodeURIComponent(dsarResult.value.email)}` : '',
)

async function lookupDsar() {
  dsarError.value = ''
  eraseSummary.value = null
  const email = dsarEmail.value.trim()
  if (!email) {
    dsarError.value = 'Enter an email address to search.'
    return
  }
  const res = await run(async () => {
    return await $fetch<DsarLookup>(`/_nuxflow/privacy?action=dsar-lookup&email=${encodeURIComponent(email)}`)
  }, { key: 'dsar-lookup', errorTitle: 'Lookup failed' })
  if (res) dsarResult.value = res
}

function openEraseModal() {
  anonymizeOrders.value = false
  eraseConfirmText.value = ''
  eraseModalOpen.value = true
}

async function confirmEraseDsar() {
  if (!dsarResult.value) return
  const res = await run(async () => {
    return await $fetch<{
      deleted: Record<string, number | boolean>
      skipped: { paidRsvps: number; paidAppointments: number; paidPasses: number; retainedOrders: number; staffRolePreserved: boolean }
    }>('/_nuxflow/privacy', {
      method: 'POST',
      body: { action: 'dsar-erase', email: dsarResult.value!.email, anonymizeOrders: anonymizeOrders.value },
    })
  }, { key: 'dsar-erase', successTitle: 'Personal data erased', errorTitle: 'Erasure failed' })
  if (res) {
    eraseModalOpen.value = false
    const skippedParts: string[] = []
    if (res.skipped.paidRsvps) skippedParts.push(`${res.skipped.paidRsvps} active paid RSVP(s)`)
    if (res.skipped.paidAppointments) skippedParts.push(`${res.skipped.paidAppointments} active paid appointment(s)`)
    if (res.skipped.paidPasses) skippedParts.push(`${res.skipped.paidPasses} active paid class pass(es)`)
    if (res.skipped.retainedOrders) skippedParts.push(`${res.skipped.retainedOrders} order record(s) retained for accounting`)
    if (res.skipped.staffRolePreserved) skippedParts.push('staff role preserved')
    eraseSummary.value = skippedParts.length
      ? `Erasure complete. Preserved: ${skippedParts.join(', ')}.`
      : 'All matching site records for this address have been erased or redacted.'
    await lookupDsar()
  }
}

// ── Consent Proof Log (Art. 7(1)) ──────────────────────────────────────────
interface ConsentLogResponse {
  logs: Array<{
    id: string
    analytics: boolean
    marketing: boolean
    consentId: string | null
    policyVersion: string | null
    createdAt: string
  }>
  total: number
  page: number
  limit: number
  summary: {
    total: number
    acceptedAll: number
    analyticsOnly: number
    marketingOnly: number
    rejectedAll: number
  }
}

const consentPage = ref(1)
const consentUrl = computed(() => `/_nuxflow/privacy?action=consent-logs&page=${consentPage.value}&limit=25`)
const { data: consentData, pending: loadingConsent, refresh: refreshConsent } = await useFetch<ConsentLogResponse>(consentUrl, { server: false })

// ── Privacy Policy Generator ───────────────────────────────────────────────
interface PolicyStatusResponse {
  exists: boolean
  page: { id: string; title: string; status: string; updatedAt: string } | null
}
const { data: policyStatus, refresh: refreshPolicy } = await useFetch<PolicyStatusResponse>('/_nuxflow/privacy?action=policy-status', { server: false })
const overwriteConfirmOpen = ref(false)

async function generatePolicy(mode: 'create' | 'overwrite') {
  const res = await run(async () => {
    return await $fetch<{ id: string; slug: string; updated: boolean }>('/_nuxflow/privacy', {
      method: 'POST',
      body: { action: 'generate-policy', mode },
    })
  }, {
    key: 'gen-policy',
    successTitle: mode === 'overwrite' ? 'Privacy policy updated' : 'Privacy policy created',
    errorTitle: "Couldn't generate privacy policy",
  })
  if (res) {
    overwriteConfirmOpen.value = false
    await refreshPolicy()
    toast.add({ title: 'Ready to review', description: 'Open /privacy in Content to review and customize.', color: 'success' })
  }
}
</script>

<template>
  <div class="space-y-6">
    <p v-if="error" class="text-sm text-red-500">{{ getErrorMessage(error, 'Could not load privacy settings') }}</p>

    <!-- 1. Data Controller, Font Proxy & Retention -->
    <UCard>
      <template #header>
        <p class="text-sm font-semibold text-gray-900 dark:text-white">Data Controller, Fonts &amp; Retention</p>
        <p class="mt-1 text-xs text-gray-500">
          Your legal controller details (used by the Privacy Policy generator), Google Fonts privacy proxy, and optional automatic data retention limits.
        </p>
      </template>
      <div class="space-y-5">
        <div class="grid gap-4 sm:grid-cols-2">
          <UFormField label="Controller / Organization name">
            <UInput v-model="form.controllerName" :maxlength="PRIVACY_LIMITS.controllerName" placeholder="Acme Ltd" class="w-full" />
          </UFormField>
          <UFormField label="Privacy / DPO contact email">
            <UInput v-model="form.dpoEmail" type="email" :maxlength="PRIVACY_LIMITS.dpoEmail" placeholder="privacy@example.com" class="w-full" />
          </UFormField>
          <UFormField label="DPO / Privacy officer name (optional)">
            <UInput v-model="form.dpoName" :maxlength="PRIVACY_LIMITS.dpoName" placeholder="Jane Doe" class="w-full" />
          </UFormField>
          <UFormField label="Controller postal address">
            <UInput v-model="form.controllerAddress" :maxlength="PRIVACY_LIMITS.controllerAddress" placeholder="123 Main St, London" class="w-full" />
          </UFormField>
        </div>

        <label class="flex items-start gap-2 text-sm cursor-pointer text-gray-700 dark:text-gray-300 pt-2 border-t border-gray-100 dark:border-gray-800">
          <input v-model="form.proxyGoogleFonts" type="checkbox" class="mt-0.5 rounded text-primary-500">
          <span>
            <span class="font-medium text-gray-900 dark:text-white">Proxy Google Fonts through this site</span>
            <span class="block text-xs text-gray-500 dark:text-gray-400">
              Recommended for GDPR: serves selected Google Fonts from your own domain (<code>/_nuxflow/fonts.css</code>) so visitors' IP addresses are never sent to Google.
            </span>
          </span>
        </label>

        <div class="pt-3 border-t border-gray-100 dark:border-gray-800 space-y-3">
          <p class="text-xs font-medium text-gray-700 dark:text-gray-300">
            Optional automatic retention windows (days, <code>0</code> = keep until manually deleted; minimum <code>30</code> days when enabled)
          </p>
          <div class="grid gap-4 sm:grid-cols-3">
            <UFormField label="Form submissions (days)">
              <UInput v-model.number="form.formSubmissionRetentionDays" type="number" min="0" :max="PRIVACY_LIMITS.maxRetentionDays" class="w-full" />
            </UFormField>
            <UFormField label="Past bookings &amp; RSVPs (days)">
              <UInput v-model.number="form.pastBookingRetentionDays" type="number" min="0" :max="PRIVACY_LIMITS.maxRetentionDays" class="w-full" />
            </UFormField>
            <UFormField label="Client gallery picks (days)">
              <UInput v-model.number="form.galleryPickRetentionDays" type="number" min="0" :max="PRIVACY_LIMITS.maxRetentionDays" class="w-full" />
            </UFormField>
          </div>
          <p class="text-xs text-gray-500">
            Built-in automatic retention always runs nightly: 90 days for audit &amp; email logs, 30 days for chatbot transcripts, spam emails, spam form entries &amp; spam/trash comments, 7–30 days for unconfirmed bookings/signups, and 400 days for consent proof logs.
          </p>
        </div>
      </div>
      <template #footer>
        <div class="flex justify-end">
          <UButton :loading="isRunning('save-privacy')" @click="saveSettings">Save privacy settings</UButton>
        </div>
      </template>
    </UCard>

    <!-- 2. Data Subject Requests (DSAR) -->
    <UCard>
      <template #header>
        <p class="text-sm font-semibold text-gray-900 dark:text-white">Data Subject Requests (DSAR)</p>
        <p class="mt-1 text-xs text-gray-500">
          Look up, export (Article 15 / 20), or erase (Article 17) all site records held for a visitor or customer by email address.
        </p>
      </template>
      <div class="space-y-4">
        <form class="flex gap-2 flex-wrap" @submit.prevent="lookupDsar">
          <UInput
            v-model="dsarEmail"
            type="email"
            placeholder="visitor@example.com"
            class="flex-1 min-w-60"
            aria-label="Email address to look up"
          />
          <UButton type="submit" icon="i-lucide-search" :loading="isRunning('dsar-lookup')">Find records</UButton>
        </form>
        <p v-if="dsarError" class="text-xs text-red-500">{{ dsarError }}</p>
        <UAlert v-if="eraseSummary" color="success" variant="soft" icon="i-lucide-check" :description="eraseSummary" />

        <div v-if="dsarResult" class="space-y-4 rounded-xl border border-gray-200 dark:border-gray-800 p-4">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p class="text-sm font-semibold text-gray-900 dark:text-white">{{ dsarResult.email }}</p>
              <p class="text-xs text-gray-500">{{ dsarTotalCount }} matching record{{ dsarTotalCount === 1 ? '' : 's' }} on this site</p>
            </div>
            <div class="flex gap-2">
              <UButton variant="outline" size="sm" icon="i-lucide-download" :to="dsarExportUrl" external download>
                Export JSON
              </UButton>
              <UButton
                color="error"
                variant="soft"
                size="sm"
                icon="i-lucide-trash-2"
                :disabled="dsarTotalCount === 0"
                @click="openEraseModal"
              >
                Erase data
              </UButton>
            </div>
          </div>

          <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
            <div class="rounded-lg bg-gray-50 dark:bg-gray-800/60 p-2">
              <p class="text-gray-500">Form entries</p>
              <p class="font-semibold text-sm">{{ dsarResult.counts.formSubmissions }}</p>
            </div>
            <div class="rounded-lg bg-gray-50 dark:bg-gray-800/60 p-2">
              <p class="text-gray-500">Comments</p>
              <p class="font-semibold text-sm">{{ dsarResult.counts.comments }}</p>
            </div>
            <div class="rounded-lg bg-gray-50 dark:bg-gray-800/60 p-2">
              <p class="text-gray-500">Mailing list</p>
              <p class="font-semibold text-sm">{{ dsarResult.counts.mailingList }}</p>
            </div>
            <div class="rounded-lg bg-gray-50 dark:bg-gray-800/60 p-2">
              <p class="text-gray-500">Appointments</p>
              <p class="font-semibold text-sm">{{ dsarResult.counts.appointments }}</p>
            </div>
            <div class="rounded-lg bg-gray-50 dark:bg-gray-800/60 p-2">
              <p class="text-gray-500">Event RSVPs</p>
              <p class="font-semibold text-sm">{{ dsarResult.counts.eventRsvps }}</p>
            </div>
            <div class="rounded-lg bg-gray-50 dark:bg-gray-800/60 p-2">
              <p class="text-gray-500">Class passes</p>
              <p class="font-semibold text-sm">{{ dsarResult.counts.classPasses }}</p>
            </div>
            <div class="rounded-lg bg-gray-50 dark:bg-gray-800/60 p-2">
              <p class="text-gray-500">Orders</p>
              <p class="font-semibold text-sm">{{ dsarResult.counts.orders }}</p>
            </div>
            <div class="rounded-lg bg-gray-50 dark:bg-gray-800/60 p-2">
              <p class="text-gray-500">Chat leads</p>
              <p class="font-semibold text-sm">{{ dsarResult.counts.chatConversations }}</p>
            </div>
            <div class="rounded-lg bg-gray-50 dark:bg-gray-800/60 p-2">
              <p class="text-gray-500">Inbox emails</p>
              <p class="font-semibold text-sm">{{ dsarResult.counts.inboxMessages }}</p>
            </div>
            <div class="rounded-lg bg-gray-50 dark:bg-gray-800/60 p-2">
              <p class="text-gray-500">Site role</p>
              <p class="font-semibold text-sm">{{ dsarResult.warnings.staffRole || (dsarResult.counts.siteRoles ? 'member' : 'none') }}</p>
            </div>
          </div>

          <UAlert
            v-if="dsarResult.warnings.activePaidRsvps || dsarResult.warnings.activePaidAppointments || dsarResult.warnings.activePaidPasses"
            color="warning"
            variant="soft"
            icon="i-lucide-triangle-alert"
            description="This address has active paid bookings or unused paid class passes. Cancel or refund them first if they should also be erased."
          />
        </div>
      </div>
    </UCard>

    <!-- 3. Privacy Policy Page Generator -->
    <UCard>
      <template #header>
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <p class="text-sm font-semibold text-gray-900 dark:text-white">Privacy Policy Page (<code>/privacy</code>)</p>
            <p class="mt-1 text-xs text-gray-500">
              Generate an editable Privacy Policy tailored to your enabled features, subprocessors, cookie banner, and controller details.
            </p>
          </div>
          <UBadge v-if="policyStatus" :color="policyStatus.exists ? 'success' : 'warning'" variant="soft">
            {{ policyStatus.exists ? `Published (${policyStatus.page?.status})` : 'Missing' }}
          </UBadge>
        </div>
      </template>
      <div class="flex flex-wrap items-center gap-3">
        <UButton
          v-if="!policyStatus?.exists"
          icon="i-lucide-file-plus"
          :loading="isRunning('gen-policy')"
          @click="generatePolicy('create')"
        >
          Create /privacy page
        </UButton>
        <template v-else>
          <UButton
            variant="outline"
            icon="i-lucide-pencil"
            :to="`/admin/content/${policyStatus.page?.id}`"
          >
            Edit /privacy
          </UButton>
          <UButton
            variant="soft"
            icon="i-lucide-sparkles"
            :loading="isRunning('gen-policy')"
            @click="overwriteConfirmOpen = true"
          >
            Regenerate from settings
          </UButton>
        </template>
      </div>
    </UCard>

    <!-- 4. Consent Proof Log (Art. 7(1)) -->
    <UCard>
      <template #header>
        <div class="flex items-center justify-between gap-2 flex-wrap">
          <div>
            <p class="text-sm font-semibold text-gray-900 dark:text-white">Cookie Consent Proof Log (Article 7(1))</p>
            <p class="mt-1 text-xs text-gray-500">
              Anonymous server-side proof of visitor consent choices, retained for 400 days (no IP addresses or personal identifiers stored).
            </p>
          </div>
          <div class="flex gap-2">
            <UButton size="xs" variant="ghost" icon="i-lucide-refresh-cw" :loading="loadingConsent" @click="refreshConsent()">Refresh</UButton>
            <UButton size="xs" variant="outline" icon="i-lucide-download" to="/_nuxflow/privacy?action=consent-logs&format=csv" external download>
              Export CSV
            </UButton>
          </div>
        </div>
      </template>

      <div v-if="consentData" class="space-y-4">
        <div class="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
          <div class="rounded-lg bg-gray-50 dark:bg-gray-800/60 p-2.5">
            <p class="text-gray-500">Total records</p>
            <p class="font-semibold text-base">{{ consentData.summary.total }}</p>
          </div>
          <div class="rounded-lg bg-gray-50 dark:bg-gray-800/60 p-2.5">
            <p class="text-gray-500">Accepted all</p>
            <p class="font-semibold text-base">{{ consentData.summary.acceptedAll }}</p>
          </div>
          <div class="rounded-lg bg-gray-50 dark:bg-gray-800/60 p-2.5">
            <p class="text-gray-500">Analytics only</p>
            <p class="font-semibold text-base">{{ consentData.summary.analyticsOnly }}</p>
          </div>
          <div class="rounded-lg bg-gray-50 dark:bg-gray-800/60 p-2.5">
            <p class="text-gray-500">Marketing only</p>
            <p class="font-semibold text-base">{{ consentData.summary.marketingOnly }}</p>
          </div>
          <div class="rounded-lg bg-gray-50 dark:bg-gray-800/60 p-2.5">
            <p class="text-gray-500">Rejected optional</p>
            <p class="font-semibold text-base">{{ consentData.summary.rejectedAll }}</p>
          </div>
        </div>

        <div v-if="consentData.logs.length" class="overflow-x-auto">
          <table class="w-full text-xs text-left">
            <thead class="border-b border-gray-200 dark:border-gray-800 text-gray-500">
              <tr>
                <th class="py-2 pr-3">Time</th>
                <th class="py-2 pr-3">Analytics</th>
                <th class="py-2 pr-3">Marketing</th>
                <th class="py-2 pr-3">Policy version</th>
                <th class="py-2">Receipt ID</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-100 dark:divide-gray-800">
              <tr v-for="row in consentData.logs" :key="row.id">
                <td class="py-2 pr-3 whitespace-nowrap">{{ formatLocalDate(row.createdAt) }}</td>
                <td class="py-2 pr-3">{{ row.analytics ? 'Granted' : 'Denied' }}</td>
                <td class="py-2 pr-3">{{ row.marketing ? 'Granted' : 'Denied' }}</td>
                <td class="py-2 pr-3 font-mono text-gray-500">{{ row.policyVersion || '—' }}</td>
                <td class="py-2 font-mono text-gray-500">{{ row.consentId || '—' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="text-xs text-gray-500">No consent choices recorded yet.</p>

        <div v-if="consentData.total > consentData.limit" class="flex justify-between items-center pt-2">
          <UButton size="xs" variant="outline" :disabled="consentPage <= 1" @click="consentPage--">Previous</UButton>
          <span class="text-xs text-gray-500">Page {{ consentPage }}</span>
          <UButton size="xs" variant="outline" :disabled="consentPage * consentData.limit >= consentData.total" @click="consentPage++">Next</UButton>
        </div>
      </div>
    </UCard>

    <!-- Erase DSAR Modal -->
    <UModal v-model:open="eraseModalOpen" title="Erase personal data?">
      <template #body>
        <div class="space-y-4">
          <p class="text-sm text-gray-600 dark:text-gray-300">
            This will permanently delete or redact matching form submissions (and uploaded files), comments, mailing list subscriptions (and Brevo sync), unpaid/cancelled bookings, chat transcripts, and inbox emails for <strong>{{ dsarResult?.email }}</strong>.
          </p>
          <label class="flex items-start gap-2 text-sm cursor-pointer">
            <input v-model="anonymizeOrders" type="checkbox" class="mt-0.5 rounded">
            <span>Also anonymize customer name, email, and shipping address on shop orders (preserves order numbers and tax/accounting totals).</span>
          </label>
          <UFormField label="Type ERASE to confirm">
            <UInput v-model="eraseConfirmText" autocomplete="off" class="w-full" />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <div class="flex justify-end gap-2 w-full">
          <UButton variant="ghost" color="neutral" @click="eraseModalOpen = false">Cancel</UButton>
          <UButton color="error" :disabled="eraseConfirmText !== 'ERASE'" :loading="isRunning('dsar-erase')" @click="confirmEraseDsar">
            Erase data
          </UButton>
        </div>
      </template>
    </UModal>

    <!-- Overwrite Privacy Policy Modal -->
    <UModal v-model:open="overwriteConfirmOpen" title="Regenerate /privacy page?">
      <template #body>
        <p class="text-sm text-gray-600 dark:text-gray-300">
          This replaces the current content of <code>/privacy</code> with a freshly generated policy based on your active settings. A revision checkpoint of your current page will be saved automatically.
        </p>
      </template>
      <template #footer>
        <div class="flex justify-end gap-2 w-full">
          <UButton variant="ghost" color="neutral" @click="overwriteConfirmOpen = false">Cancel</UButton>
          <UButton :loading="isRunning('gen-policy')" @click="generatePolicy('overwrite')">Regenerate</UButton>
        </div>
      </template>
    </UModal>
  </div>
</template>

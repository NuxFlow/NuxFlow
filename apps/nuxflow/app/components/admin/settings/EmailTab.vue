<script setup lang="ts">
import type { EmailState } from '~/types/admin-settings'

const email = defineModel<EmailState>('email', { required: true })
const props = defineProps<{
  /** Where mail goes out from while the From address is blank (GET /api/v1/settings). */
  defaultFrom?: { cloudflare: string; other: string }
  saving: boolean
  onSave: () => Promise<void>
}>()

const defaultAddress = computed(() =>
  (email.value.provider === 'cloudflare' ? props.defaultFrom?.cloudflare : props.defaultFrom?.other) ?? '')

const emailProviderOptions = [
  { label: 'Cloudflare Email (recommended)', value: 'cloudflare' },
  { label: 'Resend', value: 'resend' },
  { label: 'Brevo', value: 'brevo' },
  { label: 'ZeptoMail', value: 'zepto' },
  { label: 'Console (dev)', value: 'console' },
]

const { user: currentUser } = useUserSession()
const emailTestAddress = ref((currentUser.value as { email?: string })?.email ?? '')
const emailTestResult = ref<{ ok: boolean; message: string } | null>(null)
const testingEmail = ref(false)

// Not routed through useAdminAction(): the result (success or failure) is shown
// inline next to the button, not as a toast.
async function sendTestEmail() {
  emailTestResult.value = null
  testingEmail.value = true
  try {
    const res = await $fetch<{ message: string }>('/api/v1/settings/email-test', {
      method: 'POST',
      body: {
        sendTo: emailTestAddress.value || undefined,
        provider: email.value.provider,
        fromAddress: email.value.fromAddress || undefined,
        fromName: email.value.fromName || undefined,
        resendApiKey: email.value.resendApiKey || undefined,
        brevoApiKey: email.value.brevoApiKey || undefined,
        zeptoApiKey: email.value.zeptoApiKey || undefined,
      },
    })
    emailTestResult.value = { ok: true, message: res.message }
  } catch (e: unknown) {
    const msg = getErrorMessage(e, 'Test failed')
    emailTestResult.value = { ok: false, message: msg }
  } finally {
    testingEmail.value = false
  }
}

// ── Site outbound email log ──────────────────────────────────────────────────
interface SiteEmailLogRow {
  id: string
  toAddress: string
  subject: string
  category: string
  provider: string
  status: 'sent' | 'failed'
  error: string | null
  createdAt: string
}
interface SiteEmailLogResponse {
  logs: SiteEmailLogRow[]
  total: number
  page: number
  limit: number
}

const logStatus = ref<'all' | 'sent' | 'failed'>('all')
const logSearch = ref('')
const debouncedLogSearch = ref('')
let logSearchTimer: ReturnType<typeof setTimeout> | undefined
watch(logSearch, (v) => {
  clearTimeout(logSearchTimer)
  logSearchTimer = setTimeout(() => { debouncedLogSearch.value = v }, 300)
})
const logPage = ref(1)
watch([logStatus, debouncedLogSearch], () => { logPage.value = 1 })

const { data: logData, pending: logPending, refresh: refreshLog } = useFetch<SiteEmailLogResponse>('/api/v1/inbox', {
  query: computed(() => ({
    mode: 'log',
    status: logStatus.value,
    q: debouncedLogSearch.value || undefined,
    page: logPage.value,
  })),
  watch: [logStatus, debouncedLogSearch, logPage],
  server: false,
  default: () => ({ logs: [], total: 0, page: 1, limit: 25 }),
})

const logStatusOptions = [
  { label: 'All sends', value: 'all' },
  { label: 'Sent', value: 'sent' },
  { label: 'Failed', value: 'failed' },
]
const logTotalPages = computed(() => Math.max(1, Math.ceil(logData.value.total / logData.value.limit)))
</script>

<template>
  <UCard>
    <template #header><p class="text-sm font-semibold text-gray-900 dark:text-white">Email delivery</p></template>
    <div class="space-y-4">
      <UFormField label="Provider">
        <USelect v-model="email.provider" :items="emailProviderOptions" class="w-full" />
      </UFormField>

      <template v-if="email.provider !== 'console'">
        <UFormField
          label="From address"
          :help="email.fromAddress ? 'Clear it to go back to the default.' : defaultAddress ? `Email is sent from ${defaultAddress} until you enter a different address.` : undefined"
        >
          <UInput v-model="email.fromAddress" type="email" :placeholder="defaultAddress || 'noreply@yourdomain.com'" class="w-full" />
        </UFormField>
        <UFormField label="From name" hint="Optional — defaults to the site name">
          <UInput v-model="email.fromName" placeholder="Acme Bakery" class="w-full" />
        </UFormField>
      </template>

      <template v-if="email.provider === 'resend'">
        <UFormField label="Resend API key">
          <UInput v-model="email.resendApiKey" type="password" placeholder="re_…" />
        </UFormField>
      </template>

      <template v-if="email.provider === 'brevo'">
        <UFormField label="Brevo API key">
          <UInput v-model="email.brevoApiKey" type="password" placeholder="xkeysib-…" />
        </UFormField>
      </template>

      <template v-if="email.provider === 'zepto'">
        <UFormField label="ZeptoMail API key">
          <UInput v-model="email.zeptoApiKey" type="password" placeholder="Zoho-enczapikey …" />
        </UFormField>
      </template>

      <template v-if="email.provider === 'cloudflare'">
        <UAlert
          color="info"
          variant="soft"
          icon="i-lucide-info"
          description="No API key needed. Run `wrangler email sending enable <your-domain>` once (or onboard the domain under Email Service in the Cloudflare dashboard) for the domain your From address uses. Until then Cloudflare only delivers to verified addresses in your own account, so password resets and invites to anyone else won't arrive. Cloudflare Email is for transactional mail only — no newsletters or bulk sends."
        />
      </template>


      <template v-if="email.provider === 'console'">
        <p class="text-sm text-gray-400">Emails are logged to the server console. Use for local development only.</p>
      </template>

      <USeparator />

      <div class="space-y-3">
        <p class="text-sm font-medium text-gray-700 dark:text-gray-300">Send a test email</p>
        <div class="flex gap-2">
          <UInput
            v-model="emailTestAddress"
            type="email"
            placeholder="you@example.com"
            class="flex-1"
          />
          <UButton
            :loading="testingEmail"
            variant="outline"
            icon="i-lucide-send"
            @click="sendTestEmail"
          >
            Send test
          </UButton>
        </div>
        <p v-if="emailTestResult" :class="emailTestResult.ok ? 'text-green-600 dark:text-green-400' : 'text-red-500'" class="text-sm">
          {{ emailTestResult.message }}
        </p>
      </div>
    </div>
    <template #footer>
      <div class="flex justify-end">
        <UButton :loading="saving" @click="onSave">Save changes</UButton>
      </div>
    </template>
  </UCard>

  <UCard class="mt-6">
    <template #header>
      <div class="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p class="text-sm font-semibold text-gray-900 dark:text-white">Outbound email log</p>
          <p class="text-xs text-gray-400 mt-0.5">Recent emails sent by this site (invites, notifications, replies, receipts)</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <UInput v-model="logSearch" icon="i-lucide-search" placeholder="Search recipient or subject…" size="xs" class="w-48" />
          <USelect v-model="logStatus" :items="logStatusOptions" size="xs" class="w-28" aria-label="Status" />
          <UButton size="xs" variant="ghost" icon="i-lucide-refresh-cw" :loading="logPending" aria-label="Refresh log" @click="refreshLog()" />
        </div>
      </div>
    </template>

    <p v-if="!logData.logs.length" class="text-sm text-gray-400 py-4 text-center">No matching emails sent yet.</p>
    <ul v-else class="divide-y divide-gray-100 dark:divide-gray-800">
      <li v-for="entry in logData.logs" :key="entry.id" class="py-2.5 space-y-1">
        <div class="flex flex-wrap items-center justify-between gap-2 text-sm">
          <div class="flex items-center gap-2 min-w-0">
            <UBadge :color="entry.status === 'sent' ? 'success' : 'error'" variant="soft" size="xs">{{ entry.status === 'sent' ? 'Sent' : 'Failed' }}</UBadge>
            <span class="font-medium text-gray-900 dark:text-white truncate">{{ entry.subject }}</span>
          </div>
          <span class="text-xs text-gray-400 shrink-0">{{ formatLocalDateTime(entry.createdAt) }}</span>
        </div>
        <p class="text-xs text-gray-500 break-all">to {{ entry.toAddress }} · {{ entry.category }} · {{ entry.provider }}</p>
        <p v-if="entry.error" class="text-xs text-red-600 dark:text-red-400 break-words">{{ entry.error }}</p>
      </li>
    </ul>

    <div v-if="logTotalPages > 1" class="flex items-center justify-between pt-3 mt-3 border-t border-gray-100 dark:border-gray-800 text-xs text-gray-500">
      <UButton size="xs" variant="ghost" icon="i-lucide-chevron-left" :disabled="logPage <= 1" @click="logPage--">Newer</UButton>
      <span>Page {{ logPage }} of {{ logTotalPages }}</span>
      <UButton size="xs" variant="ghost" trailing-icon="i-lucide-chevron-right" :disabled="logPage >= logTotalPages" @click="logPage++">Older</UButton>
    </div>
  </UCard>
</template>

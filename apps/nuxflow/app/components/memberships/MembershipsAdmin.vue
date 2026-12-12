<script setup lang="ts">
import type { AdminTier } from '#shared/lib/membership-types'
const { run, isRunning } = useAdminAction()

// ── Types ────────────────────────────────────────────────────────────────────

interface Subscriber {
  id: string
  userName: string | null
  userEmail: string | null
  tierName: string | null
  provider: string
  status: string
  currentPeriodEnd: string | null
  createdAt: string
}

// ── State ─────────────────────────────────────────────────────────────────────

const activeTab = ref<'tiers' | 'subscribers'>('tiers')

const { data: tiersData, refresh: refreshTiers } = await useFetch<{ tiers: AdminTier[] }>('/api/v1/memberships')
const tiers = computed(() => tiersData.value?.tiers ?? [])

// Subscribers: find by name or email, filter by status, a page at a time.
const subSearch = ref('')
const subSearchTerm = ref('')
let subSearchTimer: ReturnType<typeof setTimeout> | undefined
watch(subSearch, (v) => {
  clearTimeout(subSearchTimer)
  subSearchTimer = setTimeout(() => { subSearchTerm.value = v.trim() }, 300)
})
const subStatus = ref('all')
const subStatusOptions = [
  { label: 'Any status', value: 'all' },
  { label: 'Active', value: 'active' },
  { label: 'Trialing', value: 'trialing' },
  { label: 'Past due', value: 'past_due' },
  { label: 'Cancelled', value: 'cancelled' },
]
const subPage = ref(1)
watch([subSearchTerm, subStatus], () => { subPage.value = 1 })
const { data: subsData } = await useFetch<{ subscribers: Subscriber[]; total: number; perPage: number }>('/api/v1/memberships/subscribers', {
  query: computed(() => ({ page: String(subPage.value), ...(subSearchTerm.value ? { q: subSearchTerm.value } : {}), ...(subStatus.value !== 'all' ? { status: subStatus.value } : {}) })),
  watch: [subPage, subSearchTerm, subStatus],
})
const subscribers = computed(() => subsData.value?.subscribers ?? [])
const subPageCount = computed(() => Math.max(1, Math.ceil((subsData.value?.total ?? 0) / (subsData.value?.perPage || 20))))

// ── Tier form ─────────────────────────────────────────────────────────────────

const showTierModal = ref(false)
const editingTier = ref<AdminTier | null>(null)
const tierLoading = computed(() => isRunning('save'))
const showAdvanced = ref(false)

const tierForm = reactive({
  name: '',
  description: '',
  price: 0,
  currency: 'GBP',
  interval: 'month' as 'month' | 'year' | 'one_time',
  features: [] as string[],
  allowPromotionCodes: false,
  trialPeriodDays: null as number | null,
  isActive: true,
  stripeProductId: '',
  stripePriceId: '',
  lsProductId: '',
  lsVariantId: '',
  paddleProductId: '',
})

const featureInput = ref('')

function openNewTier() {
  editingTier.value = null
  showAdvanced.value = false
  Object.assign(tierForm, {
    name: '',
    description: '',
    price: 0,
    // The currency the site already sells in (its other tiers), else GBP like shop and
    // event prices — a USD default kept slipping onto UK sites.
    currency: tiers.value.at(-1)?.currency?.toUpperCase() || 'GBP',
    interval: 'month',
    features: [],
    allowPromotionCodes: false,
    trialPeriodDays: null,
    isActive: true,
    stripeProductId: '',
    stripePriceId: '',
    lsProductId: '',
    lsVariantId: '',
    paddleProductId: '',
  })
  showTierModal.value = true
}

function openEditTier(tier: AdminTier) {
  editingTier.value = tier
  showAdvanced.value = false
  Object.assign(tierForm, {
    name: tier.name,
    description: tier.description ?? '',
    price: tier.price,
    currency: tier.currency,
    interval: tier.interval,
    features: [...tier.features],
    allowPromotionCodes: Boolean(tier.allowPromotionCodes),
    trialPeriodDays: tier.trialPeriodDays ?? null,
    isActive: tier.isActive,
    stripeProductId: tier.stripeProductId ?? '',
    stripePriceId: tier.stripePriceId ?? '',
    lsProductId: tier.lsProductId ?? '',
    lsVariantId: tier.lsVariantId ?? '',
    paddleProductId: tier.paddleProductId ?? '',
  })
  showTierModal.value = true
}

function addFeature() {
  const f = featureInput.value.trim()
  if (f && !tierForm.features.includes(f)) tierForm.features.push(f)
  featureInput.value = ''
}

function removeFeature(idx: number) {
  tierForm.features.splice(idx, 1)
}

async function saveTier() {
  const isEdit = Boolean(editingTier.value)
  await run(async () => {
    const body = {
      name: tierForm.name,
      description: tierForm.description || undefined,
      price: tierForm.price,
      currency: tierForm.currency,
      interval: tierForm.interval,
      features: tierForm.features,
      allowPromotionCodes: tierForm.allowPromotionCodes,
      trialPeriodDays: tierForm.interval === 'one_time' ? null : (tierForm.trialPeriodDays ? Number(tierForm.trialPeriodDays) : null),
      isActive: tierForm.isActive,
      // On an edit an emptied box clears the id (the server stores '' as none); a new tier
      // just leaves out the ones not filled in.
      stripeProductId: tierForm.stripeProductId || (isEdit ? '' : undefined),
      stripePriceId: tierForm.stripePriceId || (isEdit ? '' : undefined),
      lsProductId: tierForm.lsProductId || (isEdit ? '' : undefined),
      lsVariantId: tierForm.lsVariantId || (isEdit ? '' : undefined),
      paddleProductId: tierForm.paddleProductId || (isEdit ? '' : undefined),
    }
    if (editingTier.value) {
      await $fetch<Record<string, unknown>>(`/api/v1/memberships/${editingTier.value.id}`, { method: 'PATCH', body })
    } else {
      await $fetch<Record<string, unknown>>('/api/v1/memberships', { method: 'POST', body })
    }
    await refreshTiers()
    showTierModal.value = false
  }, { successTitle: isEdit ? 'Tier updated' : 'Tier created', errorTitle: "Couldn't save tier", key: 'save' })
}

async function deleteTier(tier: AdminTier) {
  const ok = await useConfirm().confirm({
    title: `Delete "${tier.name}"?`,
    description: 'This is blocked if any subscriber still has an active subscription on this tier — they must be migrated or cancelled first.',
    confirmLabel: 'Delete',
  })
  if (!ok) return
  await run(async () => {
    await $fetch<Record<string, unknown>>(`/api/v1/memberships/${tier.id}`, { method: 'DELETE' })
    await refreshTiers()
  }, { successTitle: 'Tier deleted', errorTitle: "Couldn't delete tier" })
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const INTERVAL_LABELS: Record<string, string> = { month: 'mo', year: 'yr', one_time: 'once' }

const statusColor: Record<string, 'success' | 'warning' | 'error' | 'neutral'> = {
  active: 'success',
  trialing: 'warning',
  past_due: 'error',
  cancelled: 'neutral',
  unpaid: 'error',
}

function syncBadge(tier: AdminTier) {
  if (tier.price === 0) return { label: 'Free', color: 'neutral' as const }
  const synced = !!(tier.stripePriceId || tier.lsVariantId || tier.paddleProductId)
  return synced
    ? { label: 'Synced', color: 'primary' as const }
    : { label: 'Unsynced', color: 'error' as const }
}

function syncTitle(tier: AdminTier) {
  const parts: string[] = []
  if (tier.stripePriceId) parts.push('Stripe')
  if (tier.lsVariantId) parts.push('Lemon Squeezy')
  if (tier.paddleProductId) parts.push('Paddle')
  return parts.length ? `Synced to: ${parts.join(', ')}` : 'Not synced to any payment provider'
}

const tabs = [
  { key: 'tiers', label: 'Tiers', icon: 'i-lucide-credit-card' },
  { key: 'subscribers', label: 'Subscribers', icon: 'i-lucide-users' },
] as const
</script>

<template>
  <div class="space-y-4">
    <div class="flex items-center justify-between">
      <h1 class="text-xl font-bold text-gray-900 dark:text-white">Memberships</h1>
    </div>

    <!-- Tabs -->
    <div class="flex gap-1 border-b border-gray-200 dark:border-gray-700">
      <button
        v-for="tab in tabs"
        :key="tab.key"
        class="flex items-center gap-1.5 px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px"
        :class="activeTab === tab.key
          ? 'border-primary-500 text-primary-600 dark:text-primary-400'
          : 'border-transparent text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'"
        @click="activeTab = tab.key"
      >
        <UIcon :name="tab.icon" class="w-4 h-4" />
        {{ tab.label }}
      </button>
    </div>

    <!-- Tiers tab -->
    <div v-if="activeTab === 'tiers'" class="space-y-4">
      <div class="flex justify-end">
        <UButton icon="i-lucide-plus" size="sm" @click="openNewTier">New tier</UButton>
      </div>

      <div v-if="tiers.length === 0" class="text-center py-16 text-gray-400">
        <UIcon name="i-lucide-credit-card" class="w-10 h-10 mx-auto mb-3 opacity-40" />
        <p class="text-sm">No membership tiers yet. Create one to get started.</p>
      </div>

      <div v-else class="grid grid-cols-1 md:grid-cols-2 gap-4">
        <UCard v-for="tier in tiers" :key="tier.id">
          <div class="flex items-start justify-between gap-4">
            <div class="min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <p class="font-semibold text-gray-900 dark:text-white">{{ tier.name }}</p>
                <UBadge :color="tier.isActive ? 'success' : 'neutral'" variant="soft" size="xs">
                  {{ tier.isActive ? 'Active' : 'Inactive' }}
                </UBadge>
                <UBadge
                  :color="syncBadge(tier).color"
                  variant="soft"
                  size="xs"
                  :title="syncTitle(tier)"
                >
                  {{ syncBadge(tier).label }}
                </UBadge>
                <UBadge v-if="tier.trialPeriodDays" color="info" variant="soft" size="xs">
                  {{ tier.trialPeriodDays }}-day trial
                </UBadge>
                <UBadge v-if="tier.allowPromotionCodes" color="neutral" variant="soft" size="xs">
                  Promo codes
                </UBadge>
              </div>
              <p class="text-2xl font-bold text-primary-500 mt-1">
                {{ formatPrice(tier.price, tier.currency) }}
                <span class="text-sm font-normal text-gray-400">/ {{ INTERVAL_LABELS[tier.interval] }}</span>
              </p>
              <p v-if="tier.description" class="text-xs text-gray-400 mt-1">{{ tier.description }}</p>
              <ul v-if="tier.features.length" class="mt-2 space-y-0.5">
                <li v-for="feat in tier.features" :key="feat" class="flex items-center gap-1.5 text-xs text-gray-500">
                  <UIcon name="i-lucide-check" class="w-3 h-3 text-primary-500 shrink-0" />
                  {{ feat }}
                </li>
              </ul>
            </div>
            <div class="flex gap-1 shrink-0">
              <UButton size="xs" variant="ghost" icon="i-lucide-pencil" :aria-label="`Edit ${tier.name}`" @click="openEditTier(tier)" />
              <UButton size="xs" variant="ghost" color="error" icon="i-lucide-trash-2" :aria-label="`Delete ${tier.name}`" @click="deleteTier(tier)" />
            </div>
          </div>
        </UCard>
      </div>
    </div>

    <!-- Subscribers tab -->
    <div v-if="activeTab === 'subscribers'" class="space-y-3">
      <div class="flex flex-wrap items-center gap-2">
        <UInput v-model="subSearch" icon="i-lucide-search" placeholder="Find by name or email…" size="sm" class="w-64" aria-label="Find subscribers" />
        <USelect v-model="subStatus" :items="subStatusOptions" size="sm" class="w-36" aria-label="Status" />
        <span class="text-xs text-gray-500 ml-auto">{{ subsData?.total ?? 0 }} subscribers</span>
      </div>
      <div v-if="subscribers.length === 0" class="text-center py-16 text-gray-400">
        <UIcon name="i-lucide-users" class="w-10 h-10 mx-auto mb-3 opacity-40" />
        <p class="text-sm">{{ subSearchTerm || subStatus !== 'all' ? 'Nothing matches.' : 'No subscribers yet.' }}</p>
      </div>

      <div v-else class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="border-b border-gray-200 dark:border-gray-700">
              <th class="text-left py-2 px-3 font-medium text-gray-500">User</th>
              <th class="text-left py-2 px-3 font-medium text-gray-500">Tier</th>
              <th class="text-left py-2 px-3 font-medium text-gray-500">Provider</th>
              <th class="text-left py-2 px-3 font-medium text-gray-500">Status</th>
              <th class="text-left py-2 px-3 font-medium text-gray-500">Renews</th>
              <th class="text-left py-2 px-3 font-medium text-gray-500">Joined</th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="sub in subscribers"
              :key="sub.id"
              class="border-b border-gray-100 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-900/30"
            >
              <td class="py-2 px-3">
                <p class="font-medium text-gray-900 dark:text-white">{{ sub.userName ?? '—' }}</p>
                <p class="text-xs text-gray-400">{{ sub.userEmail }}</p>
              </td>
              <td class="py-2 px-3 text-gray-600 dark:text-gray-300">{{ sub.tierName ?? '—' }}</td>
              <td class="py-2 px-3">
                <UBadge color="neutral" variant="soft" size="xs" class="capitalize">{{ sub.provider }}</UBadge>
              </td>
              <td class="py-2 px-3">
                <UBadge :color="statusColor[sub.status] ?? 'neutral'" variant="soft" size="xs" class="capitalize">{{ sub.status }}</UBadge>
              </td>
              <td class="py-2 px-3 text-gray-500">{{ formatLocalDate(sub.currentPeriodEnd) }}</td>
              <td class="py-2 px-3 text-gray-500">{{ formatLocalDate(sub.createdAt) }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="subPageCount > 1" class="flex items-center justify-center gap-3 text-sm">
        <UButton size="xs" variant="outline" color="neutral" icon="i-lucide-chevron-left" :disabled="subPage <= 1" aria-label="Previous page" @click="subPage--" />
        <span class="text-gray-500">Page {{ subPage }} of {{ subPageCount }}</span>
        <UButton size="xs" variant="outline" color="neutral" icon="i-lucide-chevron-right" :disabled="subPage >= subPageCount" aria-label="Next page" @click="subPage++" />
      </div>
    </div>

    <!-- Tier modal -->
    <UModal v-model:open="showTierModal" :title="editingTier ? 'Edit tier' : 'New membership tier'" :ui="{ content: 'max-w-lg' }">
      <template #body>
        <form class="space-y-4" @submit.prevent="saveTier">
          <UFormField label="Name" required>
            <UInput v-model="tierForm.name" placeholder="e.g. Pro" class="w-full" required />
          </UFormField>

          <UFormField label="Description">
            <UInput v-model="tierForm.description" placeholder="Optional description" class="w-full" />
          </UFormField>

          <div class="grid grid-cols-3 gap-3">
            <UFormField label="Price" required>
              <UInput v-model.number="tierForm.price" type="number" min="0" step="0.01" class="w-full" required />
            </UFormField>
            <UFormField label="Currency">
              <UInput v-model="tierForm.currency" placeholder="GBP" maxlength="3" class="w-full" />
            </UFormField>
            <UFormField label="Interval">
              <USelect
                v-model="tierForm.interval"
                :items="[{ label: 'Monthly', value: 'month' }, { label: 'Yearly', value: 'year' }, { label: 'One-time', value: 'one_time' }]"
                class="w-full"
              />
            </UFormField>
          </div>

          <UFormField label="Features">
            <div class="space-y-2">
              <div class="flex gap-2">
                <UInput v-model="featureInput" placeholder="Add a feature" class="flex-1" @keydown.enter.prevent="addFeature" />
                <UButton type="button" variant="outline" icon="i-lucide-plus" @click="addFeature" />
              </div>
              <div class="flex flex-wrap gap-1">
                <UBadge
                  v-for="(feat, idx) in tierForm.features"
                  :key="feat"
                  color="neutral"
                  variant="soft"
                  class="cursor-pointer"
                  @click="removeFeature(idx)"
                >
                  {{ feat }} <UIcon name="i-lucide-x" class="w-3 h-3 ml-1" />
                </UBadge>
              </div>
            </div>
          </UFormField>

          <div v-if="tierForm.price > 0" class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
            <UFormField v-if="tierForm.interval !== 'one_time'" label="Free trial (days)" hint="Stripe only; leave blank for no trial">
              <UInput v-model.number="tierForm.trialPeriodDays" type="number" min="0" max="365" placeholder="e.g. 14" class="w-full" />
            </UFormField>
            <UFormField label="Coupons" hint="Show a promo code box at Stripe Checkout">
              <UCheckbox v-model="tierForm.allowPromotionCodes" label="Allow promotion codes" class="pt-1.5" />
            </UFormField>
          </div>

          <UFormField>
            <UCheckbox v-model="tierForm.isActive" label="Active (visible to users)" />
          </UFormField>

          <!-- Advanced/Integration Settings -->
          <div class="border-t border-gray-100 dark:border-gray-800 pt-3">
            <button
              type="button"
              class="text-xs font-semibold text-primary-500 flex items-center gap-1 hover:underline mb-2"
              @click="showAdvanced = !showAdvanced"
            >
              <UIcon :name="showAdvanced ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" class="w-3.5 h-3.5" />
              Advanced / Integration IDs
            </button>

            <div v-show="showAdvanced" class="mt-2 space-y-3 pl-1">
              <p class="text-xs text-gray-400">
                Leave blank to let NuxFlow auto-sync with configured providers. Fill in manually only if you are
                migrating existing products or need to override the auto-sync.
              </p>
              <div class="grid grid-cols-2 gap-3">
                <UFormField label="Stripe Product ID">
                  <UInput v-model="tierForm.stripeProductId" placeholder="prod_..." class="w-full text-xs" />
                </UFormField>
                <UFormField label="Stripe Price ID">
                  <UInput v-model="tierForm.stripePriceId" placeholder="price_..." class="w-full text-xs" />
                </UFormField>
              </div>
              <div class="grid grid-cols-2 gap-3">
                <UFormField label="Lemon Squeezy Product ID">
                  <UInput v-model="tierForm.lsProductId" placeholder="e.g. 6789" class="w-full text-xs" />
                </UFormField>
                <UFormField label="Lemon Squeezy Variant ID">
                  <UInput v-model="tierForm.lsVariantId" placeholder="e.g. 12345" class="w-full text-xs" />
                </UFormField>
              </div>
              <div class="grid grid-cols-2 gap-3">
                <UFormField label="Paddle Price ID">
                  <UInput v-model="tierForm.paddleProductId" placeholder="pri_..." class="w-full text-xs" />
                </UFormField>
              </div>
            </div>
          </div>

          <div class="flex justify-end gap-2 pt-2">
            <UButton variant="ghost" type="button" @click="showTierModal = false">Cancel</UButton>
            <UButton type="submit" :loading="tierLoading">{{ editingTier ? 'Save changes' : 'Create tier' }}</UButton>
          </div>
        </form>
      </template>
    </UModal>
  </div>
</template>

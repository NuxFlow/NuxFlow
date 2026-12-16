<script setup lang="ts">
import type { AdminSitesResponse, SiteListing } from '#shared/lib/admin-site-types'
import type { SiteMoveSummary } from '#shared/lib/super-admin-types'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Sites' })

// poolId: the member pool the site lives in (null = this control panel's own).
// moving: locked while being moved to another pool (Move, below).
// All three are lazy: the page opens at once and they load side by side (one after another,
// each waiting on every pool, made the switch to Server Admin feel stuck).
const { data, error, refresh } = await useFetch<AdminSitesResponse>('/api/v1/admin/sites', { lazy: true })
const { locations, location } = useDataLocations()
const showPools = computed(() => (data.value?.pools.length ?? 0) > 0 || (data.value?.sites ?? []).some(s => s.poolId))
// Plans only exist while Super Admin → Platform's hosting switch is on (the API 404s otherwise).
const hostingPlatform = (await fetchAdminAccess())?.hostingPlatform ?? false
// Creating a site needs the central sign-in domain (the API refuses otherwise).
const { central } = useAccounts()
const { data: planData } = await useFetch<{ plans: { id: string; name: string }[] }>('/api/v1/admin/plans', { immediate: hostingPlatform, lazy: true })

// The select can't hold null, so "no plan" is this sentinel in the form. No plan means no
// limits, except that a customer site gets no AI on your account (ai-allowance.ts).
const UNLIMITED = 'unlimited'
// Your own (primary) site keeps platform AI without a plan, so it doesn't get the warning.
const planItems = computed(() => [
  { label: selectedSite.value?.isPrimary ? 'No plan (no limits)' : 'No plan (no limits, but no AI on your account)', value: UNLIMITED },
  ...(planData.value?.plans ?? []).map(p => ({ label: p.name, value: p.id })),
])
// Moving a site between pools (AdminSiteMoveModal). Only with pools, which need the hosting switch.
const { data: moveData, refresh: refreshMoves } = await useFetch<{ moves: SiteMoveSummary[] }>('/api/v1/admin/site-moves', { immediate: hostingPlatform, lazy: true })
const canMove = computed(() => hostingPlatform && (data.value?.pools.length ?? 0) > 0)
const unfinishedMoves = computed(() => (moveData.value?.moves ?? []).filter(m => !['done', 'cancelled'].includes(m.phase)))
const MOVE_FAILED_TEXT = "The copy didn't match, so nothing was switched. Open it to cancel the move."
const MOVE_PAUSED_TEXT = "The site is locked until the move finishes or is cancelled. Open it to continue."
const isMoveOpen = ref(false)
const moveSite = ref<SiteListing | null>(null)
const resumeMove = ref<SiteMoveSummary | null>(null)
function openMove(site: SiteListing) {
  moveSite.value = site
  resumeMove.value = null
  isMoveOpen.value = true
}
function continueMove(move: SiteMoveSummary) {
  moveSite.value = null
  resumeMove.value = move
  isMoveOpen.value = true
}
async function afterMoveChange() {
  await Promise.all([refresh(), refreshMoves()])
}

const planName = (id: string | null) => (id && planData.value?.plans.find(p => p.id === id)?.name) || 'No plan'

// useRequestURL() is the same on the server and in the browser. Reading window.location
// only in the browser left it blank in the server render, so the current site's delete
// button was rendered enabled and hydration never corrected it (the API still refuses).
const currentDomain = useRequestURL().hostname
const isCurrentSite = (site: SiteListing) => site.domain === currentDomain
// Find by name or address, filter by status (all sites are loaded: own and every pool's).
const siteSearch = ref('')
const siteStatus = ref('all')
const siteStatusOptions = [
  { label: 'Any status', value: 'all' },
  { label: 'Active', value: 'active' },
  { label: 'Waiting for setup', value: 'pending_setup' },
  { label: 'Maintenance', value: 'maintenance' },
  { label: 'Suspended', value: 'suspended' },
]
const items = computed(() => {
  const q = siteSearch.value.trim().toLowerCase()
  return (data.value?.sites ?? []).filter(s =>
    (siteStatus.value === 'all'
      || (siteStatus.value === 'pending_setup' ? !s.setupCompleted : s.status === siteStatus.value))
    && (!q
      || s.name.toLowerCase().includes(q)
      || s.domain.toLowerCase().includes(q)
      || (s.owner?.name.toLowerCase().includes(q) ?? false)
      || (s.owner?.email.toLowerCase().includes(q) ?? false)
      || (s.operatorNotes?.toLowerCase().includes(q) ?? false)))
})

type Color = 'success' | 'warning' | 'error' | 'primary' | 'neutral'
const statusColor: Record<string, Color> = { active: 'success', maintenance: 'warning', suspended: 'error' }
const billingColor: Record<string, Color> = {
  active: 'success',
  trialing: 'primary',
  past_due: 'warning',
  paused: 'warning',
  unpaid: 'error',
  canceled: 'neutral',
  incomplete: 'neutral',
  incomplete_expired: 'neutral',
  checkout: 'neutral',
}
const billingLabel: Record<string, string> = {
  active: 'Active',
  trialing: 'Trial',
  past_due: 'Past due',
  paused: 'Paused',
  unpaid: 'Unpaid',
  canceled: 'Canceled',
  incomplete: 'Incomplete',
  incomplete_expired: 'Expired',
  checkout: 'Checkout',
}

const columns = computed(() => [
  { accessorKey: 'name', header: 'Name' },
  { accessorKey: 'domain', header: 'Domain' },
  { accessorKey: 'owner', header: 'Owner' },
  ...(showPools.value ? [{ accessorKey: 'poolId', header: 'Pool' }] : []),
  { accessorKey: 'status', header: 'Status' },
  ...(hostingPlatform ? [{ accessorKey: 'billing', header: 'Billing' }, { accessorKey: 'hostingPlanId', header: 'Plan' }] : []),
  { accessorKey: 'createdAt', header: 'Created' },
  { id: 'actions', header: actionsHeader },
])

// Modal & Form States
const isEditOpen = ref(false)
const selectedSite = ref<SiteListing | null>(null)
const editForm = reactive({
  id: '',
  name: '',
  domain: '',
  status: 'active' as 'active' | 'maintenance' | 'suspended',
  locale: 'en',
  timezone: 'UTC',
  hostingPlanId: UNLIMITED,
  operatorNotes: '',
})

const isDomainsOpen = ref(false)
const domainsSite = ref<SiteListing | null>(null)
function openDomains(site: SiteListing) {
  domainsSite.value = site
  isDomainsOpen.value = true
}

const isSetupLinkOpen = ref(false)
const setupLinkSite = ref<SiteListing | null>(null)
const regeneratedSetupUrl = ref('')
const copiedSetupUrl = ref(false)
const { loading: regeneratingSetupLink, run: runRegenerateSetupLink } = useAdminAction()

function openSetupLink(site: SiteListing) {
  setupLinkSite.value = site
  regeneratedSetupUrl.value = ''
  copiedSetupUrl.value = false
  isSetupLinkOpen.value = true
}

async function regenerateSetupLink() {
  const site = setupLinkSite.value
  if (!site) return
  const url: string = `/api/v1/admin/sites/${site.id}/setup-link`
  const res = await runRegenerateSetupLink(
    () => $fetch<{ id: string; domain: string; setupToken: string }>(url, { method: 'POST' }),
    { successTitle: 'New setup link generated', errorTitle: "Couldn't generate setup link" },
  )
  if (res) regeneratedSetupUrl.value = `https://${res.domain}/setup?token=${res.setupToken}`
}

async function copyRegeneratedSetupUrl() {
  if (!regeneratedSetupUrl.value) return
  await navigator.clipboard.writeText(regeneratedSetupUrl.value)
  copiedSetupUrl.value = true
  setTimeout(() => { copiedSetupUrl.value = false }, 2000)
}

const isDeleteOpen = ref(false)
const deleteConfirmText = ref('')
const { loading: deleting, run: runDelete } = useAdminAction()
const { loading: saving, run: runSave } = useAdminAction()
const { run: runImpersonate, isRunning: isImpersonating } = useAdminAction()
const { confirm } = useConfirm()

async function signInAsCustomer(site: SiteListing) {
  const ok = await confirm({
    title: `Sign in to "${site.name}" as its owner?`,
    description: `Opens ${site.domain}/admin as this site's customer admin in a new tab. This action is recorded in the audit log.`,
    confirmLabel: 'Sign in',
  })
  if (!ok) return
  const url: string = `/api/v1/admin/sites/${site.id}/impersonate`
  const res = await runImpersonate(
    () => $fetch<{ url: string; targetUser: { email: string } }>(url, { method: 'POST' }),
    { errorTitle: "Couldn't sign in as customer", key: `impersonate:${site.id}` },
  )
  if (res?.url) window.open(res.url, '_blank', 'noopener')
}
// What a deletion couldn't remove (files, Cloudflare domains) — kept on screen, since the
// operator has to clear it by hand.
const deleteLeftovers = ref<{ domain: string; failedMediaDeletes: string[]; leftoverDomains: string[] } | null>(null)


function openEdit(site: SiteListing) {
  selectedSite.value = site
  editForm.id = site.id
  editForm.name = site.name
  editForm.domain = site.domain
  editForm.status = site.status as 'active' | 'maintenance' | 'suspended'
  editForm.locale = site.locale || 'en'
  editForm.timezone = site.timezone || 'UTC'
  editForm.hostingPlanId = site.hostingPlanId ?? UNLIMITED
  editForm.operatorNotes = site.operatorNotes ?? ''
  isEditOpen.value = true
}

function openDelete(site: SiteListing) {
  selectedSite.value = site
  deleteConfirmText.value = ''
  isDeleteOpen.value = true
}

async function saveSite() {
  const url: string = `/api/v1/admin/sites/${editForm.id}`
  await runSave(async () => {
    await $fetch<Record<string, unknown>>(url, {
      method: 'PATCH',
      body: {
        name: editForm.name,
        domain: editForm.domain,
        status: editForm.status,
        locale: editForm.locale,
        timezone: editForm.timezone,
        operatorNotes: editForm.operatorNotes.trim() || null,
        // Left out while the switch is off, so a site keeps its plan for when it's back on.
        ...(hostingPlatform ? { hostingPlanId: editForm.hostingPlanId === UNLIMITED ? null : editForm.hostingPlanId } : {}),
      },
    })
    isEditOpen.value = false
    await refresh()
  }, { successTitle: 'Site saved', errorTitle: "Couldn't save the site" })
}

async function deleteSite() {
  const site = selectedSite.value
  if (!site) return
  const url: string = `/api/v1/admin/sites/${site.id}`
  await runDelete(async () => {
    // 204 when everything went, otherwise what's left.
    const res = await $fetch<{ failedMediaDeletes: string[]; leftoverDomains: string[] } | null>(url, { method: 'DELETE' })
    isDeleteOpen.value = false
    deleteLeftovers.value = res && (res.failedMediaDeletes.length || res.leftoverDomains.length)
      ? { domain: site.domain, ...res }
      : null
    await refresh()
  }, { successTitle: `${site.domain} deleted`, errorTitle: "Couldn't delete the site" })
}
</script>

<template>
  <AdminPage title="All sites" width="wide">
    <template #actions>
      <UButton v-if="central" to="/admin/super/sites/new" icon="i-lucide-plus">New site</UButton>
      <UButton v-else icon="i-lucide-plus" disabled>New site</UButton>
    </template>

    <AdminCentralSignInRequired v-if="!central" />

    <UAlert v-if="error" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(error, 'Could not load sites')" />

    <UAlert
      v-if="data?.unreachablePools.length"
      color="warning"
      variant="soft"
      icon="i-lucide-triangle-alert"
      :description="`Couldn't reach ${data.unreachablePools.join(', ')}, so their sites aren't listed. See Super Admin → Pools.`"
    />

    <UAlert
      v-if="deleteLeftovers"
      color="warning"
      variant="soft"
      icon="i-lucide-triangle-alert"
      :title="`${deleteLeftovers.domain} was deleted, but some things couldn't be removed`"
      :close="true"
      @update:open="deleteLeftovers = null"
    >
      <template #description>
        <p v-if="deleteLeftovers.failedMediaDeletes.length">
          Files still in storage — remove them with the storage provider: {{ deleteLeftovers.failedMediaDeletes.join(', ') }}
        </p>
        <p v-if="deleteLeftovers.leftoverDomains.length">
          Domains still in Cloudflare — remove them under Custom Hostnames: {{ deleteLeftovers.leftoverDomains.join(', ') }}
        </p>
      </template>
    </UAlert>

    <UAlert
      v-for="m in unfinishedMoves"
      :key="m.id"
      :color="m.phase === 'failed' ? 'error' : 'warning'"
      variant="soft"
      icon="i-lucide-arrow-right-left"
      :title="`Moving ${m.siteDomain} hasn't finished`"
      :description="m.phase === 'failed' ? MOVE_FAILED_TEXT : MOVE_PAUSED_TEXT"
      :actions="[{ label: 'Open', onClick: () => continueMove(m) }]"
    />

    <div class="flex flex-wrap items-center gap-2">
      <UInput v-model="siteSearch" icon="i-lucide-search" placeholder="Find by name or address…" size="sm" class="w-64" aria-label="Find sites" />
      <USelect v-model="siteStatus" :items="siteStatusOptions" size="sm" class="w-36" aria-label="Status" />
      <span v-if="data" class="text-xs text-gray-500 ml-auto">{{ items.length }} of {{ data.sites.length }} sites</span>
    </div>

    <AdminLoading v-if="!data && !error" />

    <UCard v-else-if="data">
      <UTable :data="items" :columns="columns" :empty="data.sites.length > 0 ? 'No sites match your search.' : 'No sites yet.'">
        <template #name-cell="{ row }">
          <div class="flex items-center gap-1.5">
            <span class="text-sm font-medium text-gray-900 dark:text-white">{{ row.original.name }}</span>
            <UIcon
              v-if="row.original.operatorNotes"
              name="i-lucide-sticky-note"
              class="size-3.5 text-amber-500 shrink-0"
              :title="row.original.operatorNotes"
            />
            <UBadge
              v-if="row.original.billing?.wantsEu && location(row.original.poolId) === null"
              color="warning"
              variant="subtle"
              size="sm"
              class="whitespace-nowrap"
              title="The customer asked for EU data storage. Move the site to a place marked (EU)."
            >
              Wants EU
            </UBadge>
          </div>
        </template>
        <template #poolId-cell="{ row }">
          <span class="text-sm" :class="row.original.poolId ? 'text-gray-900 dark:text-white' : 'text-gray-400'">{{ row.original.poolId ?? 'This control panel' }}</span>
          <AdminEuBadge :location="location(row.original.poolId)" class="ml-1.5" />
        </template>
        <template #domain-cell="{ row }">
          <a :href="`https://${row.original.domain}`" target="_blank" class="text-primary-500 hover:underline text-sm">{{ row.original.domain }}</a>
        </template>
        <template #owner-cell="{ row }">
          <div v-if="row.original.owner" class="text-sm leading-tight">
            <div class="font-medium text-gray-900 dark:text-white">{{ row.original.owner.name }}</div>
            <div class="text-xs text-gray-500">{{ row.original.owner.email }}</div>
          </div>
          <span v-else class="text-sm text-gray-400">—</span>
        </template>
        <template #status-cell="{ row }">
          <div class="flex flex-wrap items-center gap-1">
            <UBadge :color="statusColor[row.original.status] ?? 'neutral'" variant="soft" size="xs" class="capitalize">{{ row.original.status }}</UBadge>
            <UBadge v-if="!row.original.setupCompleted" color="info" variant="soft" size="xs">Waiting for setup</UBadge>
            <UBadge v-if="row.original.moving" color="warning" variant="soft" size="xs">Moving</UBadge>
          </div>
        </template>
        <template #billing-cell="{ row }">
          <div v-if="row.original.billing" class="flex flex-wrap items-center gap-1">
            <UBadge :color="billingColor[row.original.billing.status] ?? 'neutral'" variant="soft" size="xs">
              {{ billingLabel[row.original.billing.status] ?? row.original.billing.status }}
            </UBadge>
            <span v-if="row.original.billing.cancelAtPeriodEnd" class="text-xs text-amber-600 dark:text-amber-400">Cancels</span>
          </div>
          <span v-else class="text-sm text-gray-400">—</span>
        </template>
        <template #hostingPlanId-cell="{ row }">
          <span class="text-sm" :class="row.original.hostingPlanId ? 'text-gray-900 dark:text-white' : 'text-gray-400'">{{ planName(row.original.hostingPlanId) }}</span>
        </template>
        <template #createdAt-cell="{ row }">
          <span class="text-sm text-gray-400">{{ formatLocalDate(row.original.createdAt) }}</span>
        </template>
        <template #actions-cell="{ row }">
          <div class="flex items-center gap-1.5">
            <UButton variant="ghost" size="xs" icon="i-lucide-pencil" :title="`Edit ${row.original.name}`" :aria-label="`Edit ${row.original.name}`" @click="openEdit(row.original)" />
            <UButton
              v-if="!row.original.setupCompleted && !row.original.poolId"
              variant="ghost"
              size="xs"
              icon="i-lucide-key-round"
              title="Generate a new setup link"
              :aria-label="`Generate setup link for ${row.original.name}`"
              @click="openSetupLink(row.original)"
            />
            <UButton
              variant="ghost"
              size="xs"
              icon="i-lucide-globe"
              :title="`Manage domains for ${row.original.name}`"
              :aria-label="`Manage domains for ${row.original.name}`"
              @click="openDomains(row.original)"
            />
            <!-- Not for a site still waiting for setup: it has no owner to sign in as (QA GAP-021). -->
            <UButton
              v-if="!isCurrentSite(row.original) && row.original.owner"
              variant="ghost"
              size="xs"
              icon="i-lucide-user-check"
              :loading="isImpersonating(`impersonate:${row.original.id}`)"
              :title="`Sign in as owner of ${row.original.name}`"
              :aria-label="`Sign in as owner of ${row.original.name}`"
              @click="signInAsCustomer(row.original)"
            />
            <UButton
              v-if="canMove"
              variant="ghost"
              size="xs"
              icon="i-lucide-arrow-right-left"
              :title="isCurrentSite(row.original) ? 'The site you are signed in to cannot be moved' : row.original.moving ? 'Already being moved' : `Move ${row.original.name} to another pool`"
              :aria-label="`Move ${row.original.name}`"
              :disabled="isCurrentSite(row.original) || row.original.moving"
              @click="openMove(row.original)"
            />
            <!-- A plain title attribute rather than <UTooltip> (which needs the <UApp> root in app.vue). -->
            <UButton
              variant="ghost"
              color="error"
              size="xs"
              icon="i-lucide-trash-2"
              :title="isCurrentSite(row.original) ? 'The site you are signed in to cannot be deleted' : `Delete ${row.original.name}`"
              :aria-label="`Delete ${row.original.name}`"
              :disabled="isCurrentSite(row.original)"
              @click="openDelete(row.original)"
            />
          </div>
        </template>
      </UTable>
    </UCard>

    <!-- Edit Site Modal -->
    <UModal v-model:open="isEditOpen" title="Edit Site">
      <template #body>
        <div class="space-y-4">
          <UFormField label="Site name" required>
            <UInput v-model="editForm.name" class="w-full" />
          </UFormField>
          <UFormField label="Domain" required>
            <UInput v-model="editForm.domain" class="w-full" />
          </UFormField>
          <UFormField label="Default language">
            <SiteLanguageSelect v-model="editForm.locale" />
          </UFormField>
          <UFormField label="Timezone">
            <SiteTimezoneSelect v-model="editForm.timezone" />
          </UFormField>
          <UFormField label="Status">
            <USelect
              v-model="editForm.status"
              class="w-full"
              :items="[
                { label: 'Active', value: 'active' },
                { label: 'Maintenance', value: 'maintenance' },
                { label: 'Suspended', value: 'suspended' }
              ]"
            />
          </UFormField>
          <UFormField v-if="hostingPlatform" label="Hosting plan" help="Limits apply within a minute. Manage plans in Super Admin → Plans. A customer site with no plan can only use AI on its own key; your main site never needs one.">
            <USelect v-model="editForm.hostingPlanId" :items="planItems" class="w-full" />
          </UFormField>
          <UFormField label="Operator notes (private)" help="Only visible to super admins — never shown to site admins or included in backups.">
            <UTextarea v-model="editForm.operatorNotes" :rows="3" placeholder="Client contact, billing arrangement, custom DNS notes…" class="w-full" />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <UButton variant="ghost" @click="isEditOpen = false">Cancel</UButton>
        <UButton :loading="saving" :disabled="!editForm.name || !editForm.domain" @click="saveSite">Save changes</UButton>
      </template>
    </UModal>

    <AdminSiteDomainsModal v-model:open="isDomainsOpen" :site="domainsSite" @changed="refresh" />

    <!-- Regenerate Setup Link Modal -->
    <UModal v-model:open="isSetupLinkOpen" :title="setupLinkSite ? `Setup link — ${setupLinkSite.name}` : 'Setup link'">
      <template #body>
        <div v-if="regeneratedSetupUrl" class="space-y-3">
          <p class="text-sm text-gray-500">
            Send this one-time setup link to whoever will configure <strong class="text-gray-900 dark:text-white">{{ setupLinkSite?.name }}</strong>. Any previous setup link for this site no longer works.
          </p>
          <div class="flex items-center gap-2">
            <UInput :model-value="regeneratedSetupUrl" readonly class="flex-1 font-mono text-xs" />
            <UButton :icon="copiedSetupUrl ? 'i-lucide-check' : 'i-lucide-copy'" variant="soft" @click="copyRegeneratedSetupUrl">
              {{ copiedSetupUrl ? 'Copied' : 'Copy' }}
            </UButton>
          </div>
        </div>
        <p v-else class="text-sm text-gray-500">
          Generate a fresh one-time setup link for <strong class="text-gray-900 dark:text-white">{{ setupLinkSite?.name }}</strong> ({{ setupLinkSite?.domain }}). This invalidates any previous setup link.
        </p>
      </template>
      <template #footer>
        <UButton variant="ghost" @click="isSetupLinkOpen = false">{{ regeneratedSetupUrl ? 'Done' : 'Cancel' }}</UButton>
        <UButton v-if="!regeneratedSetupUrl" :loading="regeneratingSetupLink" @click="regenerateSetupLink">Generate new link</UButton>
      </template>
    </UModal>

    <AdminSiteMoveModal v-model:open="isMoveOpen" :site="moveSite" :pools="data?.pools ?? []" :locations="locations" :resume="resumeMove" @changed="afterMoveChange" />

    <!-- Delete Site Modal -->
    <UModal v-model:open="isDeleteOpen" title="Delete Site">
      <template #body>
        <div class="space-y-4">
          <p class="text-sm text-gray-500">
            Are you absolutely sure you want to delete <strong class="text-gray-900 dark:text-white">{{ selectedSite?.name }}</strong>?
          </p>
          <p class="text-sm text-red-500 font-medium">
            Warning: This action is permanent. It deletes all the site's pages, settings, media and videos, cancels its members' paid subscriptions and its hosting subscription, and deletes accounts no other site needs.
          </p>
          <div class="space-y-2">
            <label class="text-xs text-gray-400">Type the domain <strong class="text-gray-700 dark:text-gray-300">{{ selectedSite?.domain }}</strong> to confirm:</label>
            <UInput v-model="deleteConfirmText" :placeholder="selectedSite?.domain" />
          </div>
        </div>
      </template>
      <template #footer>
        <UButton variant="ghost" @click="isDeleteOpen = false">Cancel</UButton>
        <UButton
          color="error"
          variant="solid"
          class="!bg-red-600 hover:!bg-red-700 !text-white font-semibold shadow-sm transition-colors cursor-pointer"
          :loading="deleting"
          :disabled="deleteConfirmText !== selectedSite?.domain"
          @click="deleteSite"
        >
          Delete permanently
        </UButton>
      </template>
    </UModal>
  </AdminPage>
</template>

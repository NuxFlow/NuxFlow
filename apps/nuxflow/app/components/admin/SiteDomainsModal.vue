<script setup lang="ts">
// Super Admin → Sites → Domains: view and manage a site's main and extra custom domains
// (works for both hand-made sites and hosted subscription sites, on the control plane or in pools).
import type { SiteListing } from '#shared/lib/admin-site-types'
import type { CustomerDomain, CustomerDomainPanel } from '#shared/lib/hosting-types'

const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{ site: SiteListing | null }>()
const emit = defineEmits<{ changed: [] }>()

const { run, isRunning } = useAdminAction()
const panel = ref<CustomerDomainPanel | null>(null)
const loading = ref(false)
const loadError = ref('')
const newDomain = ref('')
const confirmRemove = ref<string | null>(null)

async function load() {
  if (!props.site) return
  loading.value = true
  loadError.value = ''
  try {
    const url: string = `/api/v1/admin/sites/${props.site.id}/domains`
    panel.value = await $fetch<CustomerDomainPanel>(url)
  }
  catch (e: unknown) {
    loadError.value = getErrorMessage(e, "Couldn't load domains")
  }
  finally {
    loading.value = false
  }
}

watch([open, () => props.site?.id], ([isOpen]) => {
  if (isOpen && props.site) {
    newDomain.value = ''
    confirmRemove.value = null
    load()
  }
  else {
    panel.value = null
    loadError.value = ''
  }
})

const canAdd = computed(() => {
  const d = panel.value
  if (!d?.available) return false
  return d.allowed === null || d.used < d.allowed
})

const limitNote = computed(() => {
  const d = panel.value
  if (!d) return ''
  if (!d.available) return ''
  if (d.allowed === 0) return "This site's hosting plan does not include custom domains."
  if (d.allowed !== null && d.used >= d.allowed) return `This site's plan allows ${d.allowed} custom ${d.allowed === 1 ? 'domain' : 'domains'} (${d.used} used).`
  return ''
})

async function act(key: string, path: string, method: 'POST' | 'DELETE', hostname: string, done: string, notifyParent = false) {
  if (!props.site) return false
  const url: string = `/api/v1/admin/sites/${props.site.id}/domains${path}`
  const res = await run(
    () => $fetch<CustomerDomainPanel>(url, { method, body: { hostname } }),
    { successTitle: done, errorTitle: "Couldn't update domains", key },
  )
  if (res) {
    panel.value = res
    if (notifyParent) emit('changed')
    return true
  }
  return false
}

async function connect() {
  const hostname = newDomain.value.trim()
  if (!hostname) return
  if (await act('add', '', 'POST', hostname, 'Domain added. Add the CNAME record below.')) newDomain.value = ''
}

const check = (h: string) => act(`check:${h}`, '/check', 'POST', h, 'Status updated')
const makeMain = (h: string) => act(`main:${h}`, '/primary', 'POST', h, `${h} is now the main address`, true)

async function remove(h: string) {
  confirmRemove.value = null
  await act(`remove:${h}`, '', 'DELETE', h, `${h} removed`)
}

function stateOf(d: CustomerDomain): { label: string; color: 'success' | 'warning' | 'error' | 'neutral' | 'info' } {
  if (d.main && !d.live) return { label: 'Main address (needs attention)', color: 'warning' }
  if (d.main) return { label: 'Main address', color: 'info' }
  if (d.live) return { label: 'Working', color: 'success' }
  if (d.errors.length) return { label: 'Needs attention', color: 'warning' }
  return { label: 'Waiting for DNS', color: 'neutral' }
}
</script>

<template>
  <UModal v-model:open="open" :title="site ? `Domains — ${site.name}` : 'Domains'" :ui="{ content: 'sm:max-w-xl' }">
    <template #body>
      <div class="space-y-4">
        <div v-if="loading" class="flex items-center gap-2 text-sm text-gray-500 py-4">
          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
          Loading domains…
        </div>

        <UAlert v-else-if="loadError" color="error" variant="soft" :description="loadError" />

        <template v-else-if="panel">
          <ul class="space-y-2">
            <li v-for="d in panel.domains" :key="d.hostname" class="rounded-lg border border-gray-200 dark:border-gray-800 p-3 space-y-2">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <div class="flex items-center gap-2 min-w-0">
                  <a :href="`https://${d.hostname}`" target="_blank" class="text-sm font-medium text-gray-900 dark:text-white hover:underline truncate">{{ d.hostname }}</a>
                  <UBadge :color="stateOf(d).color" variant="subtle" size="xs">{{ stateOf(d).label }}</UBadge>
                </div>
                <div class="flex flex-wrap gap-1.5">
                  <UButton v-if="d.kind === 'custom'" size="xs" variant="soft" icon="i-lucide-refresh-cw" :loading="isRunning(`check:${d.hostname}`)" @click="check(d.hostname)">Check now</UButton>
                  <UButton v-if="!d.main && d.live" size="xs" variant="soft" :loading="isRunning(`main:${d.hostname}`)" @click="makeMain(d.hostname)">Make main</UButton>
                  <UButton v-if="!d.main && d.kind === 'custom'" size="xs" variant="ghost" color="error" icon="i-lucide-trash-2" :aria-label="`Remove ${d.hostname}`" :loading="isRunning(`remove:${d.hostname}`)" @click="confirmRemove = d.hostname" />
                </div>
              </div>

              <p v-if="!d.main && d.live" class="text-xs text-gray-500">Visitors here redirect to the main address.</p>

              <div v-if="d.kind === 'custom' && (!d.live || d.errors.length)" class="rounded-md bg-gray-50 dark:bg-gray-900 p-3 text-xs text-gray-600 dark:text-gray-300 space-y-1.5">
                <p>Add this CNAME record at the domain's DNS provider:</p>
                <div class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-mono">
                  <span class="text-gray-400">Type</span><span>CNAME</span>
                  <span class="text-gray-400">Name</span><span class="break-all">{{ d.hostname }}</span>
                  <span class="text-gray-400">Target</span><span class="break-all">{{ panel.target }}</span>
                </div>
                <template v-if="d.verification">
                  <p class="pt-1">Optional TXT ownership verification:</p>
                  <div class="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 font-mono">
                    <span class="text-gray-400">Type</span><span>{{ d.verification.type.toUpperCase() }}</span>
                    <span class="text-gray-400">Name</span><span class="break-all">{{ d.verification.name }}</span>
                    <span class="text-gray-400">Value</span><span class="break-all">{{ d.verification.value }}</span>
                  </div>
                </template>
                <ul v-if="d.errors.length" class="list-disc pl-4 text-amber-700 dark:text-amber-400">
                  <li v-for="e in d.errors" :key="e">{{ e }}</li>
                </ul>
              </div>
            </li>
          </ul>

          <UAlert
            v-if="!panel.available"
            color="warning"
            variant="soft"
            icon="i-lucide-info"
            description="Configure Cloudflare for SaaS (zone ID, API token, and CNAME target) in Super Admin → Platform before connecting custom domains."
            :actions="[{ label: 'Open Platform', to: '/admin/super/platform' }]"
          />

          <form v-else-if="canAdd" class="flex flex-wrap gap-2" @submit.prevent="connect">
            <UInput v-model="newDomain" placeholder="www.example.com" class="flex-1 min-w-[200px]" aria-label="Custom domain" autocomplete="off" />
            <UButton type="submit" :loading="isRunning('add')" :disabled="!newDomain.trim()">Add domain</UButton>
          </form>

          <p v-else-if="limitNote" class="text-xs text-gray-500">{{ limitNote }}</p>

          <div v-if="confirmRemove" class="rounded-lg border border-red-200 dark:border-red-900 bg-red-50/50 dark:bg-red-950/30 p-3 flex flex-wrap items-center justify-between gap-2">
            <p class="text-xs text-red-700 dark:text-red-300">Remove <strong>{{ confirmRemove }}</strong> from this site and Cloudflare?</p>
            <div class="flex gap-1.5">
              <UButton size="xs" variant="ghost" @click="confirmRemove = null">Cancel</UButton>
              <UButton size="xs" color="error" :loading="isRunning(`remove:${confirmRemove}`)" @click="remove(confirmRemove)">Remove</UButton>
            </div>
          </div>
        </template>
      </div>
    </template>
    <template #footer>
      <UButton variant="ghost" @click="open = false">Close</UButton>
    </template>
  </UModal>
</template>

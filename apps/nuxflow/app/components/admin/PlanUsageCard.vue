<script setup lang="ts">
import type { PlanLimitUsage, SitePlanSummary } from '#shared/lib/site-admin-types'
// The site's hosting plan and how much of each limit it uses — shown to admins only, and
// only when the site's plan sets limits or features (the built-in unlimited plan shows nothing).

const access = await fetchAdminAccess()
const isAdmin = roleAtLeast(access?.role, 'admin') || Boolean(access?.isSuperAdmin)
const { central, accountsLink } = useAccounts()

const { data } = await useFetch<SitePlanSummary>('/api/v1/site-plan', {
  immediate: isAdmin,
  lazy: true,
  headers: useRequestHeaders(['cookie', 'host']),
})

const limits = computed(() => data.value?.limits ?? [])
const features = computed(() => data.value?.features ?? [])
const changePlanUrl = computed(() => central ? accountsLink('/account/hosting') : '')

function format(value: number, unit: PlanLimitUsage['unit']): string {
  return unit === 'bytes' ? formatBytes(value) : value.toLocaleString()
}

// The bar is drawn when max > 0, or full red when max === 0 && used > 0 (downgraded).
function percent(l: PlanLimitUsage): number {
  if (l.max === 0) return l.used > 0 ? 100 : 0
  return Math.min(100, Math.round((l.used / l.max) * 100))
}

/** Hard limits that are full stop working; soft ones only inform. A limit of 0 with usage > 0 means over plan after downgrade. */
function state(l: PlanLimitUsage): { label: string; icon: string; tone: string } | null {
  if (l.max === 0) {
    return l.used > 0
      ? { label: 'Over plan — clean up or upgrade', icon: 'i-lucide-octagon-alert', tone: 'text-red-600 dark:text-red-400' }
      : null
  }
  if (l.used > l.max) {
    return l.kind === 'hard'
      ? { label: `Over limit (${format(l.used, l.unit)} of ${format(l.max, l.unit)})`, icon: 'i-lucide-octagon-alert', tone: 'text-red-600 dark:text-red-400' }
      : { label: 'Over the plan', icon: 'i-lucide-info', tone: 'text-amber-600 dark:text-amber-400' }
  }
  const pct = (l.used / l.max) * 100
  if (pct >= 100) {
    return l.kind === 'hard'
      ? { label: l.monthly ? 'Used up until the 1st' : 'Full', icon: 'i-lucide-octagon-alert', tone: 'text-red-600 dark:text-red-400' }
      : { label: 'Over the plan', icon: 'i-lucide-info', tone: 'text-amber-600 dark:text-amber-400' }
  }
  if (pct >= 80) return { label: 'Nearly full', icon: 'i-lucide-triangle-alert', tone: 'text-amber-600 dark:text-amber-400' }
  return null
}

function barClass(l: PlanLimitUsage): string {
  if (l.max === 0) return l.used > 0 ? 'bg-red-500' : 'bg-primary'
  const pct = (l.used / l.max) * 100
  if (pct >= 100 && l.kind === 'hard') return 'bg-red-500'
  if (pct >= 80) return 'bg-amber-500'
  return 'bg-primary'
}
</script>

<template>
  <UCard v-if="isAdmin && data?.plan && (limits.length || features.length)">
    <template #header>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p class="text-sm font-semibold text-gray-900 dark:text-white">Your plan: {{ data.plan.name }}</p>
          <p class="text-xs text-gray-500">Monthly allowances reset on the 1st of each month at 00:00 UTC</p>
        </div>
        <UButton
          v-if="changePlanUrl"
          :to="changePlanUrl"
          external
          size="xs"
          variant="soft"
          trailing-icon="i-lucide-arrow-up-right"
        >
          Change plan
        </UButton>
      </div>
    </template>
    <div class="space-y-4">
      <ul v-if="limits.length" class="grid gap-4 sm:grid-cols-2">
        <li v-for="l in limits" :key="l.key" class="space-y-1.5">
          <div class="flex items-baseline justify-between gap-2 text-sm">
            <span class="text-gray-700 dark:text-gray-300">{{ l.label }}</span>
            <span v-if="l.max === 0" class="tabular-nums text-red-600 dark:text-red-400">{{ format(l.used, l.unit) }} (not included in plan)</span>
            <span v-else class="tabular-nums text-gray-900 dark:text-white">{{ format(l.used, l.unit) }} <span class="text-gray-500">of {{ format(l.max, l.unit) }}</span></span>
          </div>
          <div
            v-if="l.max > 0 || l.used > 0"
            class="h-1.5 rounded-full bg-gray-100 dark:bg-gray-800 overflow-hidden"
            role="meter"
            :aria-label="l.label"
            :aria-valuenow="l.used"
            aria-valuemin="0"
            :aria-valuemax="Math.max(l.max, l.used, 1)"
            :aria-valuetext="`${format(l.used, l.unit)} of ${format(l.max, l.unit)}`"
          >
            <div class="h-full rounded-full" :class="barClass(l)" :style="{ width: `${percent(l)}%` }" />
          </div>
          <p v-if="state(l)" class="flex items-center gap-1 text-xs" :class="state(l)!.tone">
            <UIcon :name="state(l)!.icon" class="size-3.5" />
            {{ state(l)!.label }}
          </p>
        </li>
      </ul>
      <div v-if="features.length" class="pt-3 border-t border-gray-100 dark:border-gray-800">
        <p class="text-xs font-medium text-gray-500 mb-2">Included features</p>
        <ul class="flex flex-wrap gap-2">
          <li v-for="f in features" :key="f.key">
            <UBadge
              :color="f.included ? 'success' : 'neutral'"
              variant="subtle"
              size="sm"
              :icon="f.included ? 'i-lucide-check' : 'i-lucide-minus'"
            >
              {{ f.label }}
            </UBadge>
          </li>
        </ul>
      </div>
    </div>
  </UCard>
</template>

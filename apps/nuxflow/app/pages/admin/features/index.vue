<script setup lang="ts">
import {
  DEFAULT_SITE_FEATURES,
  intersectSiteFeatures,
  parseSiteFeatures,
  SITE_FEATURE_DEFINITIONS,
  SITE_FEATURE_PRESETS,
  SITE_FEATURES_KEY,
  type SiteFeatureKey,
  type SiteFeatures,
} from '#shared/lib/site-features'
import type { SiteSettingsResponse } from '#shared/lib/site-settings-types'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Features' })

const { data, error: loadError, refresh } = await useFetch<SiteSettingsResponse>('/api/v1/settings', { server: false })
const access = useAdminAccessState()
const { run, isRunning } = useAdminAction()
const saving = computed(() => isRunning('save'))

const features = reactive<SiteFeatures>({ ...DEFAULT_SITE_FEATURES })

watch(data, (d) => {
  if (!d) return
  Object.assign(features, parseSiteFeatures(d.settings[SITE_FEATURES_KEY]))
}, { immediate: true })

const CATEGORIES = [
  { key: 'publishing', label: 'Publishing & Content' },
  { key: 'engagement', label: 'Audience & Engagement' },
  { key: 'commerce', label: 'Bookings, Sales & Memberships' },
  { key: 'advanced', label: 'AI & Developer Tools' },
] as const

const planFeatures = computed(() => access.value?.planFeatures ?? null)

function isAllowedByPlan(key: SiteFeatureKey): boolean {
  return !planFeatures.value || planFeatures.value[key] !== false
}

function modulesIn(category: (typeof CATEGORIES)[number]['key']) {
  return SITE_FEATURE_DEFINITIONS.filter(m => m.category === category && isAllowedByPlan(m.key))
}

const visibleCategories = computed(() => CATEGORIES.filter(c => modulesIn(c.key).length > 0))
const availableDefinitions = computed(() => SITE_FEATURE_DEFINITIONS.filter(m => isAllowedByPlan(m.key)))

async function persist(next: SiteFeatures, message: string) {
  await run(async () => {
    await $fetch<Record<string, unknown>>('/api/v1/settings', {
      method: 'PATCH',
      body: { settings: { [SITE_FEATURES_KEY]: next } },
    })
    // Update shared admin access immediately so the sidebar and settings tabs reflect the change live.
    if (access.value) {
      access.value = {
        ...access.value,
        features: intersectSiteFeatures(next, planFeatures.value),
      }
    }
    await refresh()
  }, { key: 'save', successTitle: message, errorTitle: "Couldn't update features" })
}

async function toggleModule(key: SiteFeatureKey, value: boolean) {
  if (!isAllowedByPlan(key)) return
  const prev = features[key]
  features[key] = value
  const def = SITE_FEATURE_DEFINITIONS.find(m => m.key === key)
  try {
    await persist({ ...features }, `${def?.label ?? key} ${value ? 'shown' : 'hidden'}`)
  }
  catch {
    features[key] = prev
  }
}

async function applyPreset(preset: (typeof SITE_FEATURE_PRESETS)[number]) {
  for (const mod of availableDefinitions.value) {
    features[mod.key] = preset.features[mod.key]
  }
  await persist({ ...features }, `Applied "${preset.label}" preset`)
}

const enabledCount = computed(() => availableDefinitions.value.filter(m => features[m.key]).length)
</script>

<template>
  <AdminPage
    title="Features"
    description="Choose which modules appear in your admin sidebar and settings. Turning a module off only hides its interface — none of your existing content or data is ever deleted."
    width="default"
  >
    <template #actions>
      <UBadge color="neutral" variant="subtle" size="md">
        {{ enabledCount }} of {{ availableDefinitions.length }} active
      </UBadge>
    </template>

    <UAlert
      v-if="loadError"
      color="error"
      variant="soft"
      icon="i-lucide-circle-alert"
      :description="getErrorMessage(loadError, 'Could not load your feature settings')"
    />

    <!-- One-click presets -->
    <section class="space-y-2.5">
      <h2 class="text-xs font-semibold uppercase tracking-wider text-muted">Quick presets</h2>
      <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          v-for="preset in SITE_FEATURE_PRESETS"
          :key="preset.id"
          type="button"
          :disabled="saving || Boolean(loadError)"
          class="flex flex-col items-start gap-1.5 p-3.5 rounded-xl border border-default bg-default hover:border-primary/40 hover:bg-elevated/40 transition-colors text-left cursor-pointer disabled:opacity-50"
          @click="applyPreset(preset)"
        >
          <div class="flex items-center gap-2 text-sm font-semibold text-highlighted">
            <UIcon :name="preset.icon" class="size-4 text-primary shrink-0" />
            <span>{{ preset.label }}</span>
          </div>
          <p class="text-xs text-muted leading-relaxed">{{ preset.description }}</p>
        </button>
      </div>
    </section>

    <!-- Categorized module cards -->
    <section v-for="category in visibleCategories" :key="category.key" class="space-y-3">
      <h2 class="text-xs font-semibold uppercase tracking-wider text-muted">{{ category.label }}</h2>
      <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div
          v-for="mod in modulesIn(category.key)"
          :key="mod.key"
          class="rounded-xl border p-4 flex items-start justify-between gap-4 transition-colors"
          :class="features[mod.key]
            ? 'border-default bg-default'
            : 'border-default/60 bg-elevated/30 opacity-80'"
        >
          <div class="flex items-start gap-3 min-w-0">
            <div
              class="size-9 rounded-lg flex items-center justify-center shrink-0 mt-0.5"
              :class="features[mod.key] ? 'bg-primary/10 text-primary' : 'bg-elevated text-muted'"
            >
              <UIcon :name="mod.icon" class="size-4.5" />
            </div>
            <div class="min-w-0 space-y-1.5">
              <p class="text-sm font-semibold text-highlighted">{{ mod.label }}</p>
              <p class="text-xs text-muted leading-relaxed">{{ mod.description }}</p>
              <div class="flex flex-wrap gap-1 pt-0.5">
                <UBadge
                  v-for="item in mod.includes"
                  :key="item"
                  color="neutral"
                  variant="subtle"
                  size="xs"
                >
                  {{ item }}
                </UBadge>
              </div>
            </div>
          </div>
          <USwitch
            :model-value="features[mod.key]"
            :disabled="saving || Boolean(loadError)"
            :aria-label="`Toggle ${mod.label}`"
            class="shrink-0 mt-0.5"
            @update:model-value="(val: boolean) => toggleModule(mod.key, val)"
          />
        </div>
      </div>
    </section>
  </AdminPage>
</template>

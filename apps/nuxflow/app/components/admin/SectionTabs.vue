<script setup lang="ts">
export interface AdminSectionTab {
  key: string
  label: string
  icon?: string
  badge?: string | number
  group?: string
}

export interface AdminSectionLink {
  label: string
  icon?: string
  to: string
}

const props = defineProps<{
  tabs: readonly AdminSectionTab[]
  links?: readonly AdminSectionLink[]
}>()

const active = defineModel<string>({ required: true })

// Group tabs cleanly when optional `group` labels are provided, keeping flat order otherwise.
const groupedTabs = computed(() => {
  const hasGroups = props.tabs.some(t => t.group)
  if (!hasGroups) return [{ label: null as string | null, items: props.tabs }]
  const groups: Array<{ label: string | null; items: AdminSectionTab[] }> = []
  for (const tab of props.tabs) {
    const label = tab.group ?? null
    const last = groups[groups.length - 1]
    if (last && last.label === label) last.items.push(tab)
    else groups.push({ label, items: [tab] })
  }
  return groups
})
</script>

<template>
  <div class="flex flex-col md:flex-row gap-6 items-start">
    <!-- Responsive navigation: horizontal scrollable bar on mobile, vertical sidebar on md+ -->
    <!-- Stays in view on md+ while a long section scrolls (QA GAP-017). -->
    <nav class="w-full md:w-52 shrink-0 flex md:flex-col gap-1 overflow-x-auto pb-1 md:pb-0 md:sticky md:top-4 md:max-h-[calc(100dvh-6rem)] md:overflow-y-auto">
      <template v-for="(section, idx) in groupedTabs" :key="section.label ?? idx">
        <p
          v-if="section.label"
          class="hidden md:block px-3 pt-3 pb-1 first:pt-0 text-[11px] font-semibold uppercase tracking-wider text-muted"
        >
          {{ section.label }}
        </p>
        <button
          v-for="tab in section.items"
          :key="tab.key"
          type="button"
          class="shrink-0 md:w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors text-left cursor-pointer"
          :class="active === tab.key
            ? 'bg-primary/10 text-primary'
            : 'text-toned hover:bg-elevated hover:text-highlighted'"
          @click="active = tab.key"
        >
          <UIcon v-if="tab.icon" :name="tab.icon" class="size-4 shrink-0" />
          <span class="truncate flex-1">{{ tab.label }}</span>
          <UBadge v-if="tab.badge !== undefined" color="neutral" variant="subtle" size="xs">
            {{ tab.badge }}
          </UBadge>
        </button>
      </template>

      <div
        v-if="links?.length"
        class="hidden md:block pt-2 mt-2 border-t border-default space-y-0.5 w-full"
      >
        <NuxtLink
          v-for="link in links"
          :key="link.to"
          :to="link.to"
          class="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium transition-colors text-toned hover:bg-elevated hover:text-highlighted"
        >
          <UIcon v-if="link.icon" :name="link.icon" class="size-4 shrink-0" />
          <span class="truncate">{{ link.label }}</span>
        </NuxtLink>
      </div>
    </nav>

    <!-- Mobile footer links when links exist -->
    <div v-if="links?.length" class="flex md:hidden flex-wrap gap-2 -mt-3">
      <UButton
        v-for="link in links"
        :key="link.to"
        :to="link.to"
        :icon="link.icon"
        size="xs"
        variant="outline"
        color="neutral"
      >
        {{ link.label }}
      </UButton>
    </div>

    <!-- Active tab content -->
    <div class="flex-1 min-w-0 w-full space-y-4">
      <slot />
    </div>
  </div>
</template>

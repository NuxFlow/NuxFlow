<script setup lang="ts">
const colorMode = useColorMode()
const { primary, neutral, primaryPresets, neutralPresets, reset } = useAdminTheme()

const modeOptions = [
  { value: 'light', label: 'Light', icon: 'i-lucide-sun' },
  { value: 'dark', label: 'Dark', icon: 'i-lucide-moon' },
  { value: 'system', label: 'System', icon: 'i-lucide-monitor' },
] as const

const currentModeIcon = computed(() => {
  if (colorMode.preference === 'system') return 'i-lucide-monitor'
  return colorMode.value === 'dark' ? 'i-lucide-moon' : 'i-lucide-sun'
})

const isDefault = computed(() => primary.value === DEFAULT_ADMIN_PRIMARY && neutral.value === DEFAULT_ADMIN_NEUTRAL && colorMode.preference === 'system')
</script>

<template>
  <UPopover :content="{ align: 'end', sideOffset: 8 }">
    <UButton
      :icon="currentModeIcon"
      color="neutral"
      variant="ghost"
      size="sm"
      aria-label="Admin appearance"
      title="Admin appearance"
    />

    <template #content>
      <div class="w-64 p-3.5 space-y-4">
        <div class="flex items-center justify-between">
          <span class="text-xs font-semibold uppercase tracking-wider text-muted">Admin theme</span>
          <UButton
            v-if="!isDefault"
            size="xs"
            variant="link"
            color="neutral"
            class="px-0"
            @click="reset(); colorMode.preference = 'system'"
          >
            Reset
          </UButton>
        </div>

        <!-- Light / Dark / System -->
        <div class="space-y-1.5">
          <p class="text-xs font-medium text-toned">Mode</p>
          <div class="grid grid-cols-3 gap-1 p-1 rounded-lg bg-elevated border border-default">
            <button
              v-for="opt in modeOptions"
              :key="opt.value"
              type="button"
              class="flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-md text-xs font-medium transition-colors cursor-pointer"
              :class="colorMode.preference === opt.value
                ? 'bg-default text-highlighted shadow-xs'
                : 'text-muted hover:text-highlighted'"
              @click="colorMode.preference = opt.value"
            >
              <UIcon :name="opt.icon" class="size-3.5" />
              {{ opt.label }}
            </button>
          </div>
        </div>

        <!-- Accent color -->
        <div class="space-y-1.5">
          <p class="text-xs font-medium text-toned">Accent</p>
          <div class="grid grid-cols-4 gap-1.5">
            <button
              v-for="preset in primaryPresets"
              :key="preset.value"
              type="button"
              class="flex items-center gap-1.5 px-2 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer"
              :class="primary === preset.value
                ? 'border-primary bg-primary/10 text-highlighted'
                : 'border-default bg-default hover:bg-elevated text-toned'"
              :title="preset.label"
              @click="primary = preset.value"
            >
              <span class="size-3 rounded-full shrink-0 ring-1 ring-black/10 dark:ring-white/20" :style="{ backgroundColor: preset.swatch }" />
              <span class="truncate">{{ preset.label }}</span>
            </button>
          </div>
        </div>

        <!-- Neutral surface -->
        <div class="space-y-1.5">
          <p class="text-xs font-medium text-toned">Surface</p>
          <div class="grid grid-cols-3 gap-1.5">
            <button
              v-for="preset in neutralPresets"
              :key="preset.value"
              type="button"
              class="flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg border text-xs font-medium transition-colors cursor-pointer"
              :class="neutral === preset.value
                ? 'border-primary bg-primary/10 text-highlighted'
                : 'border-default bg-default hover:bg-elevated text-toned'"
              @click="neutral = preset.value"
            >
              <span class="size-2.5 rounded-full shrink-0" :style="{ backgroundColor: preset.swatch }" />
              {{ preset.label }}
            </button>
          </div>
        </div>
      </div>
    </template>
  </UPopover>
</template>

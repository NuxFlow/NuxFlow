<script setup lang="ts">
import { accentOr } from '../utils/theme-colors'
import { computed } from 'vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import type { SpacingValue } from '../types'
import { spacingToCss } from '../utils/spacing'

const props = withDefaults(defineProps<{
  sectionLabel?: string
  sectionTitle?: string
  sectionDesc?: string
  numFeatures?: string
  feat1Icon?: string
  feat1Title?: string
  feat1Desc?: string
  feat2Icon?: string
  feat2Title?: string
  feat2Desc?: string
  feat3Icon?: string
  feat3Title?: string
  feat3Desc?: string
  feat4Icon?: string
  feat4Title?: string
  feat4Desc?: string
  iconColor?: string
  align?: 'left' | 'center'
  /** The "Style" field (stored as `style` — see utils/block-props.ts). */
  blockStyle?: 'plain' | 'card' | 'icon-top'
  gap?: number
  bgColor?: string
  padding?: SpacingValue
}>(), {
  numFeatures: '3',
  feat1Icon: 'i-lucide-zap',
  feat1Title: 'Fast & reliable',
  feat1Desc: 'Built for performance from the ground up.',
  feat2Icon: 'i-lucide-shield-check',
  feat2Title: 'Secure by default',
  feat2Desc: 'Enterprise-grade security you can trust.',
  feat3Icon: 'i-lucide-sparkles',
  feat3Title: 'Easy to use',
  feat3Desc: 'Intuitive interface your whole team will love.',
  feat4Icon: 'i-lucide-globe',
  feat4Title: 'Works everywhere',
  feat4Desc: 'Access from any device, any time.',
  iconColor: '',
  align: 'center',
  blockStyle: 'plain',
  gap: 32,
  sectionLabel: undefined,
  sectionTitle: undefined,
  sectionDesc: undefined,
  bgColor: undefined,
  padding: undefined,
})

interface Feature { icon: string; title: string; desc: string }

const features = computed((): Feature[] => {
  const all: Feature[] = [
    { icon: props.feat1Icon ?? '', title: props.feat1Title ?? '', desc: props.feat1Desc ?? '' },
    { icon: props.feat2Icon ?? '', title: props.feat2Title ?? '', desc: props.feat2Desc ?? '' },
    { icon: props.feat3Icon ?? '', title: props.feat3Title ?? '', desc: props.feat3Desc ?? '' },
    { icon: props.feat4Icon ?? '', title: props.feat4Title ?? '', desc: props.feat4Desc ?? '' },
  ]
  return all.slice(0, Math.max(1, Math.min(4, Number(props.numFeatures ?? 3))))
})

// One card per row on phones. Four cards used to be `grid-cols-2` even at phone width,
// leaving ~150px per card; with the icon beside the text that squeezed the text into a
// ~60px column. Three and four columns only once there's room for them (md/lg).
const gridCols = computed(() => ({
  1: 'grid-cols-1',
  2: 'grid-cols-1 sm:grid-cols-2',
  3: 'grid-cols-1 md:grid-cols-3',
  4: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4',
}[features.value.length] ?? 'grid-cols-1 md:grid-cols-3'))

const hasBg = computed(() => !!props.bgColor)

const containerStyle = computed(() => {
  const p = props.padding
  const padding = spacingToCss(p, '48px 24px')
  return hasBg.value ? { backgroundColor: props.bgColor, padding } : { padding }
})

// When bgColor is explicitly set, derive text/card colors from its luminance so
// they're always readable against that fixed background regardless of dark mode.
// When bgColor is not set the block inherits the page background and Tailwind's
// dark: classes handle text/card colors instead.
function hexLuminance(hex: string): number {
  const h = hex.replace('#', '')
  if (h.length < 6) return 255
  const r = Number.parseInt(h.slice(0, 2), 16)
  const g = Number.parseInt(h.slice(2, 4), 16)
  const b = Number.parseInt(h.slice(4, 6), 16)
  return 0.299 * r + 0.587 * g + 0.114 * b
}

const onDark = computed(() => hasBg.value && hexLuminance(props.bgColor!) < 128)
const titleStyle = computed(() => hasBg.value ? { color: onDark.value ? '#f9fafb' : '#111827' } : undefined)
const muteStyle  = computed(() => hasBg.value ? { color: onDark.value ? '#9ca3af' : '#6b7280' } : undefined)
// Same hex-opacity-suffix issue as CanvasBlockHero: use color-mix() when the
// value is a CSS variable so the icon background stays correct after theme changes.
const iconBgColor = computed(() => {
  const color = accentOr(props.iconColor)
  return color.startsWith('var(')
    ? `color-mix(in srgb, ${color} 10%, transparent)`
    : `${color}18`
})

const cardStyle  = computed(() => hasBg.value ? {
  borderWidth: '1px',
  borderStyle: 'solid',
  borderColor: onDark.value ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.06)',
  backgroundColor: onDark.value ? 'rgba(255,255,255,0.05)' : '#ffffff',
  boxShadow: onDark.value ? 'none' : '0 4px 6px -1px rgba(0,0,0,0.03), 0 2px 4px -2px rgba(0,0,0,0.03)',
} : undefined)
</script>

<template>
  <section class="canvas-features" :style="containerStyle">
    <!-- Optional section header -->
    <div v-if="sectionLabel || sectionTitle || sectionDesc" class="mx-auto max-w-5xl text-center mb-12 space-y-3">
      <p v-if="sectionLabel" class="text-xs font-semibold uppercase tracking-widest" :style="{ color: accentOr(iconColor) }">{{ sectionLabel }}</p>
      <h2 v-if="sectionTitle" class="text-2xl sm:text-3xl font-bold text-balance" :class="!hasBg && 'text-gray-900 dark:text-white'" :style="titleStyle">{{ sectionTitle }}</h2>
      <p v-if="sectionDesc" class="max-w-xl mx-auto" :class="!hasBg && 'text-gray-500 dark:text-gray-400'" :style="muteStyle">{{ sectionDesc }}</p>
    </div>

    <!-- `canvas-features-grid` + `data-count` and `canvas-features-card` are stable hooks
         for theme CSS (e.g. a bento layout) — target these rather than the Tailwind column
         classes, which change with the responsive breakpoints above. -->
    <div
      class="canvas-features-grid mx-auto max-w-5xl grid"
      :class="gridCols"
      :data-count="features.length"
      :style="{ gap: `${gap ?? 32}px` }"
    >
      <div
        v-for="feat in features"
        :key="feat.title"
        class="canvas-features-card flex min-w-0 transition-all duration-300"
        :class="{
          'flex-col': blockStyle === 'icon-top' || align === 'center',
          'flex-row gap-4': blockStyle !== 'icon-top' && align === 'left',
          'items-center': align === 'center',
          'text-center': align === 'center',
          'rounded-2xl p-6 shadow-sm shadow-gray-200/50 dark:shadow-none hover:shadow-md hover:shadow-gray-200/80 dark:hover:shadow-none hover:-translate-y-0.5': blockStyle === 'card',
          'border border-gray-100 dark:border-gray-800/80 bg-white dark:bg-gray-900': blockStyle === 'card' && !hasBg,
          'p-0': blockStyle !== 'card',
        }"
        :style="blockStyle === 'card' ? cardStyle : undefined"
      >
        <!-- Icon -->
        <div
          class="flex items-center justify-center w-11 h-11 rounded-xl shrink-0"
          :class="align === 'center' ? 'mx-auto mb-4' : blockStyle === 'icon-top' ? 'mb-4' : ''"
          :style="{ backgroundColor: iconBgColor }"
        >
          <UIcon
            :name="feat.icon"
            mode="svg"
            class="w-5 h-5"
            :style="{ color: accentOr(iconColor) }"
          />
        </div>

        <!-- Text — min-w-0 lets it shrink inside the flex row instead of pushing past the
             card edge; break-words wraps a long unbroken token. -->
        <div class="min-w-0 flex-1 break-words">
          <h3 class="text-base font-semibold mb-1.5" :class="!hasBg && 'text-gray-900 dark:text-white'" :style="titleStyle">{{ feat.title }}</h3>
          <p class="text-sm leading-relaxed" :class="!hasBg && 'text-gray-500 dark:text-gray-400'" :style="muteStyle">{{ feat.desc }}</p>
        </div>
      </div>
    </div>
  </section>
</template>

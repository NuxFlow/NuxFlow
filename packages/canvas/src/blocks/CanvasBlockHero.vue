<script setup lang="ts">
import { computed } from 'vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import type { SpacingValue } from '../types'
import { safeHref } from '../utils/sanitize-html'
import { newTabAttrs } from '../utils/links'
import { spacingToCss } from '../utils/spacing'
import { parseVideoUrl, videoBackgroundUrl } from '../utils/video-url'
import { normalizeImageValue, type ImageFieldValue } from '../utils/json'
import NuxImage from './NuxImage.vue'

const props = withDefaults(defineProps<{
  /** Open the button's link in a new tab. */
  ctaNewTab?: boolean
  headline?: string
  subtext?: string
  ctaLabel?: string
  ctaUrl?: string
  cta2Label?: string
  cta2Url?: string
  align?: 'left' | 'center' | 'right'
  bgColor?: string
  bgGradient?: string
  textColor?: string
  ctaBgColor?: string
  logoIcon?: string
  showDecorations?: boolean
  padding?: SpacingValue
  /** A YouTube, Vimeo or public Cloudflare Stream video playing silently behind the hero. */
  bgVideo?: string
  /** How much the background video is darkened, 0–90 (%), so text stays readable. */
  bgVideoDim?: number
  /** Optional background image (shown when no background video is set). */
  bgImage?: string | ImageFieldValue
  /** How much the background image is darkened, 0–90 (%), so text stays readable. */
  bgOverlay?: number
  /** Vertical focal position of the background image. */
  bgPosition?: 'center' | 'top' | 'bottom'
}>(), {
  headline: 'Welcome to our site',
  subtext: 'We help you build amazing things.',
  ctaLabel: 'Get started',
  ctaUrl: '/',
  align: 'center',
  bgColor: '#ffffff',
  textColor: '#111827',
  cta2Label: undefined,
  cta2Url: undefined,
  bgGradient: undefined,
  ctaBgColor: undefined,
  logoIcon: undefined,
  padding: undefined,
  bgVideo: '',
  bgVideoDim: 40,
  bgImage: '',
  bgOverlay: 40,
  bgPosition: 'center',
})

const bgVideoUrl = computed(() => {
  const ref = parseVideoUrl(props.bgVideo)
  return ref ? videoBackgroundUrl(ref) : null
})
const bgVideoDimStyle = computed(() => ({ background: `rgba(0, 0, 0, ${Math.min(90, Math.max(0, Number(props.bgVideoDim ?? 40))) / 100})` }))
const bgImageUrl = computed(() => normalizeImageValue(props.bgImage).url)
const bgOverlayAlpha = computed(() => Math.min(90, Math.max(0, Number(props.bgOverlay ?? 40))) / 100)
const bgPositionClass = computed(() => ({
  center: 'object-center',
  top: 'object-top',
  bottom: 'object-bottom',
}[props.bgPosition ?? 'center']))

const containerStyle = computed(() => ({
  background: props.bgGradient || props.bgColor,
  color: props.textColor,
  padding: spacingToCss(props.padding, '80px 24px'),
}))

// A theme's `main h1` rule beat the inherited colour, so the headline ignored "Text colour"
// (QA GAP-010). Set on the heading itself, but only once someone has chosen a colour: the
// default leaves the theme's headline colour alone.
const headlineStyle = computed(() => (props.textColor && props.textColor.toLowerCase() !== '#111827' ? { color: props.textColor } : undefined))

const primaryCtaBg = computed(() => props.ctaBgColor || props.textColor)
const primaryCtaColor = computed(() => props.bgGradient ? '#030712' : (props.bgColor ?? '#ffffff'))

// For decorative elements (glow, logo shadow) that need a low-opacity variant of
// ctaBgColor: hex values get the two-digit alpha suffix appended; CSS variables
// (e.g. var(--nuxflow-primary)) use color-mix() instead because string
// concatenation produces invalid CSS like "var(--nuxflow-primary)1f".
const glowColor = computed(() => {
  if (!props.ctaBgColor) return 'rgba(0, 220, 130, 0.12)'
  return props.ctaBgColor.startsWith('var(')
    ? `color-mix(in srgb, ${props.ctaBgColor} 12%, transparent)`
    : `${props.ctaBgColor}1f`
})

const logoStyle = computed(() => {
  const color = props.ctaBgColor || 'var(--nuxflow-primary, #00dc82)'
  const shadow = color.startsWith('var(')
    ? `0 20px 25px -5px color-mix(in srgb, ${color} 30%, transparent)`
    : `0 20px 25px -5px ${color}4d`
  return { background: color, boxShadow: shadow }
})
</script>

<template>
  <section class="canvas-hero relative overflow-hidden" :style="containerStyle">
    <!-- Background video: muted and looping, cropped to cover the hero like a background image -->
    <div v-if="bgVideoUrl" class="canvas-hero-video absolute inset-0 overflow-hidden pointer-events-none" aria-hidden="true">
      <iframe
        :src="bgVideoUrl"
        title=""
        tabindex="-1"
        allow="autoplay; encrypted-media; picture-in-picture"
        class="canvas-hero-video-frame"
      />
      <div class="absolute inset-0" :style="bgVideoDimStyle" />
    </div>
    <!-- Background image (when no background video is set) -->
    <div v-else-if="bgImageUrl" class="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden="true">
      <NuxImage :src="bgImageUrl" alt="" class="w-full h-full object-cover" :class="bgPositionClass" loading="eager" />
      <div v-if="bgOverlayAlpha > 0" class="absolute inset-0" :style="{ background: `rgba(0, 0, 0, ${bgOverlayAlpha})` }" />
    </div>
    <!-- Grid overlay -->
    <div
      v-if="showDecorations"
      class="absolute inset-0 pointer-events-none"
      style="background-image: linear-gradient(to right, #ffffff08 1px, transparent 1px), linear-gradient(to bottom, #ffffff08 1px, transparent 1px); background-size: 40px 40px;"
    />
    <!-- Glow -->
    <div
      v-if="showDecorations"
      class="absolute top-0 left-1/2 -translate-x-1/2 w-[600px] h-[300px] rounded-full blur-3xl pointer-events-none"
      :style="{ background: glowColor }"
    />

    <div
      class="relative mx-auto max-w-5xl px-6 space-y-8"
      :class="{
        'text-left': align === 'left',
        'text-center': align === 'center',
        'text-right': align === 'right',
      }"
    >
      <!-- Logo mark -->
      <div
        v-if="logoIcon"
        :class="align === 'center' ? 'inline-flex' : 'flex'"
        class="items-center justify-center w-16 h-16 rounded-2xl mb-2 animate-pulse"
        :style="logoStyle"
      >
        <UIcon :name="logoIcon" mode="svg" class="w-8 h-8 text-white" />
      </div>

      <h1 class="text-4xl sm:text-5xl lg:text-6xl font-extrabold tracking-tight leading-tight text-balance break-words" :style="headlineStyle">{{ headline }}</h1>
      <p v-if="subtext" class="text-lg sm:text-xl opacity-80 max-w-2xl leading-relaxed whitespace-pre-wrap" :class="align === 'center' ? 'mx-auto' : ''">{{ subtext }}</p>

      <!-- CTAs -->
      <div
        v-if="ctaLabel || cta2Label"
        class="flex flex-col sm:flex-row items-stretch sm:items-center gap-3 sm:gap-4 max-w-xs sm:max-w-none"
        :class="align === 'center' ? 'justify-center mx-auto' : align === 'right' ? 'justify-end ml-auto' : 'justify-start'"
      >
        <a
          v-if="ctaLabel"
          :href="safeHref(ctaUrl)"
          v-bind="newTabAttrs(ctaNewTab)"
          class="inline-flex items-center justify-center w-full sm:w-auto px-7 py-3.5 rounded-xl font-semibold text-sm shadow-lg transition-opacity hover:opacity-90"
          :style="{ backgroundColor: primaryCtaBg, color: primaryCtaColor }"
        >
          {{ ctaLabel }}
        </a>
        <a
          v-if="cta2Label"
          :href="safeHref(cta2Url)"
          v-bind="newTabAttrs(ctaNewTab)"
          class="inline-flex items-center justify-center w-full sm:w-auto px-7 py-3.5 rounded-xl font-semibold text-sm border transition-colors hover:bg-white/10"
          style="border-color: rgba(255,255,255,0.2);"
        >
          {{ cta2Label }}
        </a>
      </div>
    </div>
  </section>
</template>

<style scoped>
.canvas-hero-video {
  container-type: size;
}
/* A 16:9 player scaled until it covers the whole hero, whatever the hero's shape. */
.canvas-hero-video-frame {
  position: absolute;
  top: 50%;
  left: 50%;
  width: max(100%, 177.78cqh);
  height: max(100%, 56.25cqw);
  transform: translate(-50%, -50%);
  border: 0;
}
@media (prefers-reduced-motion: reduce) {
  .canvas-hero-video-frame { display: none; }
}
</style>

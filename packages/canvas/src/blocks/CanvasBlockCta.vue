<script setup lang="ts">
import { accentOr, onAccentOr } from '../utils/theme-colors'
import { computed } from 'vue'
import type { SpacingValue } from '../types'
import { safeHref } from '../utils/sanitize-html'
import { newTabAttrs } from '../utils/links'
import { spacingToCss } from '../utils/spacing'
import { normalizeImageValue, type ImageFieldValue } from '../utils/json'
import NuxImage from './NuxImage.vue'

const props = withDefaults(defineProps<{
  /** Open the button's link in a new tab. */
  btnNewTab?: boolean
  headline?: string
  subtext?: string
  btnLabel?: string
  btnUrl?: string
  bgColor?: string
  bgImage?: string | ImageFieldValue
  bgOverlay?: number
  bgPosition?: 'center' | 'top' | 'bottom'
  textColor?: string
  btnColor?: string
  padding?: SpacingValue
}>(), {
  headline: 'Ready to get started?',
  subtext: 'Join thousands of happy customers.',
  btnLabel: 'Sign up free',
  btnUrl: '/contact',
  bgColor: '',
  bgImage: '',
  bgOverlay: 40,
  bgPosition: 'center',
  textColor: '',
  btnColor: '#0f172a',
  padding: undefined,
})

const bgImageUrl = computed(() => normalizeImageValue(props.bgImage).url)
const bgOverlayAlpha = computed(() => Math.min(90, Math.max(0, Number(props.bgOverlay ?? 40))) / 100)
const bgPositionClass = computed(() => ({
  center: 'object-center',
  top: 'object-top',
  bottom: 'object-bottom',
}[props.bgPosition ?? 'center']))

const containerStyle = computed(() => {
  const p = props.padding
  return {
    backgroundColor: accentOr(props.bgColor),
    color: onAccentOr(props.textColor),
    padding: spacingToCss(p, '48px 24px'),
  }
})
</script>

<template>
  <section class="canvas-cta relative overflow-hidden" :style="containerStyle">
    <div v-if="bgImageUrl" class="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden="true">
      <NuxImage :src="bgImageUrl" alt="" class="w-full h-full object-cover" :class="bgPositionClass" />
      <div v-if="bgOverlayAlpha > 0" class="absolute inset-0" :style="{ background: `rgba(0, 0, 0, ${bgOverlayAlpha})` }" />
    </div>
    <div class="relative mx-auto max-w-2xl text-center">
      <h2 class="text-3xl font-bold mb-3">{{ headline }}</h2>
      <p v-if="subtext" class="text-base opacity-80 mb-6">{{ subtext }}</p>
      <a
        v-if="btnLabel"
        :href="safeHref(btnUrl)"
        v-bind="newTabAttrs(btnNewTab)"
        class="inline-block px-6 py-3 rounded-lg font-semibold text-sm transition-opacity hover:opacity-90"
        :style="{ backgroundColor: btnColor, color: accentOr(bgColor) }"
      >
        {{ btnLabel }}
      </a>
    </div>
  </section>
</template>

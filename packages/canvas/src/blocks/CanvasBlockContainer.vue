<script setup lang="ts">
import { computed } from 'vue'
import type { SpacingValue } from '../types'
import { spacingToCss } from '../utils/spacing'
import { normalizeImageValue, type ImageFieldValue } from '../utils/json'
import NuxImage from './NuxImage.vue'

const props = withDefaults(defineProps<{
  bgColor?: string
  bgImage?: string | ImageFieldValue
  bgOverlay?: number
  bgPosition?: 'center' | 'top' | 'bottom'
  maxWidth?: 'full' | 'lg' | 'md' | 'sm'
  padding?: SpacingValue
}>(), {
  maxWidth: 'full',
  bgColor: undefined,
  bgImage: '',
  bgOverlay: 0,
  bgPosition: 'center',
  padding: undefined,
})

const maxWidthClass = computed(() => ({
  full: 'max-w-none',
  lg: 'max-w-5xl mx-auto',
  md: 'max-w-3xl mx-auto',
  sm: 'max-w-xl mx-auto',
}[props.maxWidth ?? 'full']))

const bgImageUrl = computed(() => normalizeImageValue(props.bgImage).url)
const bgOverlayAlpha = computed(() => Math.min(90, Math.max(0, Number(props.bgOverlay ?? 0))) / 100)
const bgPositionClass = computed(() => ({
  center: 'object-center',
  top: 'object-top',
  bottom: 'object-bottom',
}[props.bgPosition ?? 'center']))

const containerStyle = computed(() => {
  const p = props.padding
  const style: Record<string, string> = {}
  if (p) style.padding = spacingToCss(p, '')
  if (props.bgColor) style.backgroundColor = props.bgColor
  return style
})
</script>

<template>
  <div class="canvas-container relative overflow-hidden" :style="containerStyle">
    <div v-if="bgImageUrl" class="absolute inset-0 overflow-hidden pointer-events-none" aria-hidden="true">
      <NuxImage :src="bgImageUrl" alt="" class="w-full h-full object-cover" :class="bgPositionClass" />
      <div v-if="bgOverlayAlpha > 0" class="absolute inset-0" :style="{ background: `rgba(0, 0, 0, ${bgOverlayAlpha})` }" />
    </div>
    <div class="canvas-container__inner relative" :class="maxWidthClass">
      <slot name="default" />
    </div>
  </div>
</template>

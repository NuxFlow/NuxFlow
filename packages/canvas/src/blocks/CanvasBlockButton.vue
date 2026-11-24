<script setup lang="ts">
import { accentOr, onAccentOr } from '../utils/theme-colors'
import { computed } from 'vue'
import type { SpacingValue } from '../types'
import { safeHref } from '../utils/sanitize-html'
import { newTabAttrs } from '../utils/links'
import { spacingToCss } from '../utils/spacing'

const props = withDefaults(defineProps<{
  /** Open the button's link in a new tab. */
  newTab?: boolean
  label?: string
  url?: string
  align?: 'left' | 'center' | 'right'
  size?: 'sm' | 'md' | 'lg'
  rounded?: 'none' | 'md' | 'lg' | 'full'
  bgColor?: string
  textColor?: string
  padding?: SpacingValue
}>(), {
  label: 'Click here',
  url: '#',
  align: 'center',
  size: 'md',
  rounded: 'lg',
  bgColor: '',
  textColor: '',
  padding: undefined,
})

const containerStyle = computed(() => {
  const p = props.padding
  return {
    padding: spacingToCss(p, '16px 24px'),
  }
})

const buttonStyle = computed(() => {
  return {
    // Blank = the site's accent colour (and readable text on it).
    backgroundColor: accentOr(props.bgColor),
    color: onAccentOr(props.textColor),
  }
})
</script>

<template>
  <div
    class="canvas-button w-full"
    :style="containerStyle"
  >
    <div
      class="flex"
      :class="{
        'justify-start': align === 'left',
        'justify-center': align === 'center',
        'justify-end': align === 'right',
      }"
    >
      <a
        :href="safeHref(url)"
        v-bind="newTabAttrs(newTab)"
        class="inline-flex items-center justify-center font-semibold transition-all duration-200 hover:opacity-90 active:scale-[0.98] shadow-sm"
        :style="buttonStyle"
        :class="[
          size === 'sm' ? 'px-4 py-2 text-sm' : '',
          size === 'md' ? 'px-6 py-3 text-base' : '',
          size === 'lg' ? 'px-8 py-4 text-lg' : '',
          rounded === 'none' ? 'rounded-none' : '',
          rounded === 'md' ? 'rounded-md' : '',
          rounded === 'lg' ? 'rounded-xl' : '',
          rounded === 'full' ? 'rounded-full' : '',
        ]"
      >
        {{ label }}
      </a>
    </div>
  </div>
</template>

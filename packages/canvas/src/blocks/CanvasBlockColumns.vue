<script setup lang="ts">
import { computed } from 'vue'
import type { SpacingValue } from '../types'
import { spacingToCss } from '../utils/spacing'
import { columnTemplateFor } from '../utils/block-props'

const props = withDefaults(defineProps<{
  columns?: '2' | '3' | '4'
  layout?: string
  verticalAlign?: 'stretch' | 'top' | 'center' | 'bottom'
  reverseOnMobile?: boolean
  gap?: number
  padding?: SpacingValue
}>(), {
  columns: '2',
  layout: 'equal',
  verticalAlign: 'stretch',
  reverseOnMobile: false,
  gap: 24,
  padding: undefined,
})

const customTemplate = computed(() => columnTemplateFor(props.columns, props.layout))

const gridClass = computed(() => {
  const alignClass = {
    stretch: 'items-stretch',
    top: 'items-start',
    center: 'items-center',
    bottom: 'items-end',
  }[props.verticalAlign ?? 'stretch']

  const baseCols = customTemplate.value
    ? 'grid-cols-1 canvas-columns__grid--custom'
    : ({
        '2': 'grid-cols-1 md:grid-cols-2',
        '3': 'grid-cols-1 md:grid-cols-3',
        '4': 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4',
      }[props.columns ?? '2'])

  return [
    baseCols,
    alignClass,
    props.reverseOnMobile ? 'canvas-columns__grid--reverse-mobile' : '',
  ]
})

const containerStyle = computed(() => ({ padding: spacingToCss(props.padding, '24px') }))

const gridStyle = computed(() => ({
  gap: `${props.gap ?? 24}px`,
  ...(customTemplate.value ? { '--cols-template': customTemplate.value } : {}),
}))

// Reducing the column count only hides the extra slots — their block data is
// preserved in CanvasBlockData.children and reappears if the count goes back up.
const activeSlots = computed(() => {
  const count = Number.parseInt(props.columns ?? '2', 10)
  return (['col1', 'col2', 'col3', 'col4'] as const).slice(0, count)
})
</script>

<template>
  <div class="canvas-columns" :style="containerStyle">
    <div class="grid" :class="gridClass" :style="gridStyle">
      <div v-for="slotName in activeSlots" :key="slotName" class="canvas-columns__col">
        <slot :name="slotName" />
      </div>
    </div>
  </div>
</template>

<style scoped>
@media (min-width: 768px) {
  .canvas-columns__grid--custom {
    grid-template-columns: var(--cols-template);
  }
}

@media (max-width: 767.98px) {
  .canvas-columns__grid--reverse-mobile {
    display: flex;
    flex-direction: column-reverse;
  }
}
</style>

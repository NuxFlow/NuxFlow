<script setup lang="ts">
import { computed, watch } from 'vue'
import type { SpacingValue } from '../types'
import { spacingToCss } from '../utils/spacing'
import { useCanvasHost, type CanvasClassPass } from '../host'
import { useBlockData } from '../composables/useBlockData'
import { useSiteLocale } from '../composables/useSiteLocale'
import { formatAmount } from '../utils/money-format'

const props = withDefaults(defineProps<{
  title?: string
  description?: string
  buttonText?: string
  bgColor?: string
  textColor?: string
  padding?: SpacingValue
}>(), {
  title: 'Class passes',
  description: 'Save when you book a block of sessions.',
  buttonText: 'Buy now',
  bgColor: undefined,
  textColor: undefined,
  padding: undefined,
})

const host = useCanvasHost()
// In the server-rendered page for search engines, then checked again in the browser: the page
// around it is cached whole, and what's on sale changes without that page being saved.
const list = useBlockData<{ passes: CanvasClassPass[]; canBuy: boolean }>(
  () => 'class-passes',
  async () => (await host.listClassPasses?.()) ?? { passes: [], canBuy: false },
  { refreshOnMount: true },
)
const passes = computed(() => list.data.value?.passes ?? [])
const canBuy = computed(() => list.data.value?.canBuy ?? false)
const loaded = computed(() => !list.pending.value || Boolean(list.data.value))
watch(list.error, (err) => { if (err) console.error('Failed to load class passes:', err) })

const containerStyle = computed(() => ({
  backgroundColor: props.bgColor || 'transparent',
  color: props.textColor || 'inherit',
  padding: spacingToCss(props.padding, '60px 24px'),
}))

const locale = useSiteLocale()
function price(pass: CanvasClassPass): string {
  return formatAmount(pass.price, pass.currency, locale.value)
}

function sessions(pass: CanvasClassPass): string {
  return pass.credits === 1 ? '1 session' : `${pass.credits} sessions`
}

function validity(pass: CanvasClassPass): string {
  return pass.validDays ? `Valid for ${pass.validDays} days` : 'Never expires'
}

</script>

<template>
  <section class="canvas-class-passes w-full" :style="containerStyle">
    <div class="mx-auto max-w-5xl px-6">
      <div v-if="title || description" class="text-center mb-10 space-y-3">
        <h2 v-if="title" class="text-3xl font-extrabold tracking-tight leading-tight md:text-4xl text-gray-900 dark:text-white">{{ title }}</h2>
        <p v-if="description" class="text-lg text-gray-500 dark:text-gray-400 max-w-2xl mx-auto whitespace-pre-wrap">{{ description }}</p>
      </div>
      <p v-if="loaded && passes.length === 0" class="text-center text-sm text-gray-500 dark:text-gray-400">No passes are on sale at the moment.</p>
      <div class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <div
          v-for="pass in passes"
          :key="pass.id"
          class="canvas-class-pass flex flex-col rounded-2xl border border-gray-200 dark:border-gray-800 p-6"
        >
          <h3 class="text-lg font-bold text-gray-900 dark:text-white">{{ pass.name }}</h3>
          <p class="text-3xl font-extrabold text-gray-900 dark:text-white mt-2">{{ price(pass) }}</p>
          <p class="text-sm font-medium text-primary-600 dark:text-primary-400 mt-1">{{ sessions(pass) }}</p>
          <p v-if="pass.description" class="text-sm text-gray-500 dark:text-gray-400 mt-3 whitespace-pre-wrap">{{ pass.description }}</p>
          <p v-if="pass.onlyFor?.length" class="text-sm text-gray-500 dark:text-gray-400 mt-2">For: {{ pass.onlyFor.join(', ') }}</p>
          <p v-if="pass.introOnly" class="text-xs font-medium text-primary-600 dark:text-primary-400 mt-2">Intro offer, for first-time customers</p>
          <p class="text-xs text-gray-400 mt-3">{{ validity(pass) }}</p>
          <a
            v-if="canBuy"
            :href="`/booking/passes?buy=${pass.id}`"
            class="mt-auto inline-flex justify-center rounded-lg bg-primary-500 px-4 py-2 text-sm font-semibold text-[color:var(--nuxflow-on-primary,#0f172a)] hover:bg-primary-600 transition-colors"
            :style="{ marginTop: '1.25rem' }"
          >
            {{ buttonText }}
          </a>
        </div>
      </div>
    </div>
  </section>
</template>

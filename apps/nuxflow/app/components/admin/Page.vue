<script setup lang="ts">
const props = withDefaults(defineProps<{
  title?: string
  description?: string
  width?: 'narrow' | 'default' | 'wide' | 'full'
  backTo?: string
  backLabel?: string
}>(), {
  title: undefined,
  description: undefined,
  width: 'full',
  backTo: undefined,
  backLabel: undefined,
})

const widthClass = computed(() => {
  switch (props.width) {
    case 'narrow': return 'max-w-3xl mx-auto'
    case 'default': return 'max-w-5xl mx-auto'
    case 'wide': return 'max-w-7xl mx-auto'
    default: return ''
  }
})
</script>

<template>
  <div class="space-y-5" :class="widthClass">
    <div v-if="backTo" class="-mb-2">
      <UButton
        :to="backTo"
        icon="i-lucide-arrow-left"
        variant="link"
        color="neutral"
        size="sm"
        class="px-0"
      >
        {{ backLabel || 'Back' }}
      </UButton>
    </div>

    <div v-if="title || $slots.title || $slots.actions" class="flex flex-wrap items-start justify-between gap-3">
      <div class="min-w-0 space-y-1">
        <slot name="title">
          <h1 v-if="title" class="text-xl font-semibold tracking-tight text-highlighted">
            {{ title }}
          </h1>
        </slot>
        <p v-if="description" class="text-sm text-muted max-w-2xl">
          {{ description }}
        </p>
      </div>
      <div v-if="$slots.actions" class="flex flex-wrap items-center gap-2 shrink-0">
        <slot name="actions" />
      </div>
    </div>

    <slot />
  </div>
</template>

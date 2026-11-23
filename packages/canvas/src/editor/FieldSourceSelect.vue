<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import type { FieldSchema, SelectOption } from '../types'
import { useCanvasHost } from '../host'

// A text field whose value is one of the site's own things (a form's address): a picker of
// what exists, from CanvasHost.listFieldOptions. Without the host method, or when loading
// fails, it falls back to typing the value, so a block can always still be set up.

const props = defineProps<{ field: FieldSchema; modelValue: unknown }>()
const emit = defineEmits<{ 'update:modelValue': [value: string] }>()

const host = useCanvasHost()
const options = ref<SelectOption[] | null>(null)
const failed = ref(false)

onMounted(async () => {
  if (!props.field.source || !host.listFieldOptions) {
    failed.value = true
    return
  }
  try {
    options.value = await host.listFieldOptions(props.field.source)
  }
  catch {
    failed.value = true
  }
})

const value = computed(() => String(props.modelValue ?? ''))
// A saved value that's no longer on the list (a deleted form) stays visible, marked missing.
const missing = computed(() => Boolean(value.value) && Boolean(options.value) && !options.value!.some(o => o.value === value.value))

const inputClass = 'w-full px-3 py-1.5 text-sm rounded-md border border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-900 text-gray-900 dark:text-gray-100 focus:outline-none focus:ring-2 focus:ring-primary-500'
</script>

<template>
  <input
    v-if="failed"
    :value="value"
    :placeholder="field.placeholder"
    :class="inputClass"
    @input="emit('update:modelValue', ($event.target as HTMLInputElement).value)"
  >
  <div v-else class="space-y-1">
    <select
      :value="value"
      :disabled="!options"
      :class="inputClass"
      @change="emit('update:modelValue', ($event.target as HTMLSelectElement).value)"
    >
      <option value="">{{ options ? (options.length ? 'Choose…' : 'Nothing to choose yet') : 'Loading…' }}</option>
      <option v-if="missing" :value="value">{{ value }} (not found)</option>
      <option v-for="opt in options ?? []" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
    </select>
    <p v-if="missing" class="text-xs text-amber-600 dark:text-amber-400">This no longer exists. Choose another.</p>
  </div>
</template>

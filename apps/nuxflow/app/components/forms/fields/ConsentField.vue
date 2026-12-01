<script setup lang="ts">
const props = defineProps<{
  field: { label: string; placeholder?: string; required?: boolean }
  modelValue?: boolean
}>()
const emit = defineEmits<{ 'update:modelValue': [v: boolean] }>()

const policyUrl = computed(() => {
  const raw = props.field.placeholder?.trim() || '/privacy'
  if (raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/\\')) return raw
  return /^https:\/\//i.test(raw) ? raw : '/privacy'
})
</script>

<template>
  <UFormField :required="field.required">
    <label class="flex items-start gap-2.5 cursor-pointer text-sm">
      <UCheckbox
        :model-value="Boolean(modelValue)"
        class="mt-0.5"
        @update:model-value="emit('update:modelValue', Boolean($event))"
      />
      <span>
        {{ field.label || 'I agree to the privacy policy' }}
        <span v-if="field.required" class="text-red-500 ml-0.5">*</span>
        <NuxtLink
          v-if="!policyUrl.startsWith('https://')"
          :to="policyUrl"
          target="_blank"
          class="underline ml-1 text-primary-600 dark:text-primary-400"
        >
          Privacy policy
        </NuxtLink>
        <a
          v-else
          :href="policyUrl"
          target="_blank"
          rel="noopener"
          class="underline ml-1 text-primary-600 dark:text-primary-400"
        >
          Privacy policy
        </a>
      </span>
    </label>
  </UFormField>
</template>

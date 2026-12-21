<script setup lang="ts">
// Comments on this item: on, off, or (null) the content type's default, which is on.
defineProps<{ disabled?: boolean }>()

const allowComments = defineModel<boolean | null>({ required: true })
</script>

<template>
  <UCard class="text-sm">
    <div class="flex items-center justify-between gap-3">
      <div>
        <p class="font-medium">Comments</p>
        <p class="text-gray-400 text-xs mt-0.5">
          {{ allowComments === null ? 'Inheriting type default (on)' : allowComments ? 'Enabled for this post' : 'Disabled for this post' }}
        </p>
      </div>
      <USwitch
        :model-value="allowComments ?? true"
        :disabled="disabled"
        @update:model-value="allowComments = $event"
      />
    </div>
    <div v-if="allowComments !== null && !disabled" class="mt-2">
      <UButton variant="ghost" size="xs" class="text-gray-400" @click="allowComments = null">
        Reset to type default
      </UButton>
    </div>
  </UCard>
</template>

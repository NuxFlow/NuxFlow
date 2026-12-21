<script setup lang="ts">
// Renaming or moving a media folder (useMediaFolders). Open while `folder` is set.
defineProps<{
  parentOptions: { label: string; value: string }[]
  saving: boolean
}>()

defineEmits<{ save: [] }>()

const folder = defineModel<{ id: string; name: string; parentId: string } | null>('folder', { required: true })
</script>

<template>
  <UModal :open="!!folder" title="Rename or move folder" @update:open="(v: boolean) => { if (!v) folder = null }">
    <template #body>
      <form v-if="folder" class="space-y-4" @submit.prevent="$emit('save')">
        <UFormField label="Name">
          <UInput v-model="folder.name" class="w-full" maxlength="100" autofocus />
        </UFormField>
        <UFormField label="Inside">
          <USelect v-model="folder.parentId" :items="parentOptions" class="w-full" />
        </UFormField>
        <div class="flex justify-end gap-2">
          <UButton variant="ghost" color="neutral" @click="folder = null">Cancel</UButton>
          <UButton type="submit" :loading="saving" :disabled="!folder.name.trim()">Save</UButton>
        </div>
      </form>
    </template>
  </UModal>
</template>

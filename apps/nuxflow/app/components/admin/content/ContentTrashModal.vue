<script setup lang="ts">
// Moving a live page to the Trash: what should its address do? (useContentRowActions)
import type { ContentListItem } from '#shared/lib/content-list-types'
import type { TrashAddressChoice } from '~/composables/useContentRowActions'

defineProps<{
  target: ContentListItem | null
  /** Why the redirect address won't do, or null. */
  problem: string | null
  busy: boolean
}>()

defineEmits<{ confirm: [] }>()

const open = defineModel<boolean>('open', { required: true })
const choice = defineModel<TrashAddressChoice>('choice', { required: true })
const redirect = defineModel<string>('redirect', { required: true })

const choices = [
  { value: 'redirect', label: 'Send visitors to another page', description: 'A permanent (301) redirect. Best when something else replaces it: search engines pass its ranking on.' },
  { value: '410', label: "Tell search engines it's gone for good", description: '410 Gone: it drops out of search results faster than a plain "not found".' },
  { value: '404', label: 'Nothing for now', description: 'Its address shows "Page not found". You can add a redirect later under SEO → Redirects.' },
]
</script>

<template>
  <UModal
    v-model:open="open"
    :title="`Move “${target?.title ?? ''}” to the Trash`"
  >
    <template #body>
      <div class="space-y-4" data-testid="trash-address-choice">
        <p class="text-sm text-gray-600 dark:text-gray-300">
          This page is live<template v-if="target?.path"> at <code>{{ target.path }}</code></template>. People and search engines may have that address saved or linked. What should it do?
        </p>
        <URadioGroup v-model="choice" :items="choices" />
        <UFormField v-if="choice === 'redirect'" label="Send visitors to" :error="redirect.trim() ? problem ?? undefined : undefined">
          <UInput v-model="redirect" placeholder="/new-page" class="w-full" data-testid="trash-redirect-input" />
        </UFormField>
        <p class="text-xs text-gray-400">Restoring the page later removes this rule, so its address works again.</p>
      </div>
    </template>
    <template #footer>
      <UButton variant="ghost" @click="open = false">Cancel</UButton>
      <UButton
        color="error"
        :loading="busy"
        :disabled="!!problem"
        @click="$emit('confirm')"
      >
        Move to Trash
      </UButton>
    </template>
  </UModal>
</template>

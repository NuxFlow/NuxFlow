<script setup lang="ts">
import { SITE_LANGUAGES } from '#shared/lib/site-locale'

// `existingLocales`: languages this page already has a version in, marked and not offered
// again (QA GAP-004 — the dialog offered them with no hint).
const props = defineProps<{ contentItemId: string; sourceLocale?: string | null; existingLocales?: string[] }>()
const emit = defineEmits<{
  translated: [id: string, locale: string]
  close: []
}>()

const toast = useToast()
const loading = ref(false)
const error = ref('')

// The site's languages (shared/lib/site-locale.ts), minus the page's own: English is one
// of them, for a site whose default language is something else.
const commonLocales = computed(() => [
  ...SITE_LANGUAGES.filter(l => l.value !== (props.sourceLocale ?? '')).map(l => {
    const done = props.existingLocales?.includes(l.value) ?? false
    return { label: `${l.label} (${l.value})${done ? ' — already translated' : ''}`, value: l.value, disabled: done }
  }),
  { label: 'Another language…', value: '__custom__' },
])

const selectedLocale = ref('')
const customLocale = ref('')

const resolvedLocale = computed(() =>
  selectedLocale.value === '__custom__' ? customLocale.value.trim() : selectedLocale.value,
)

async function translate(manual = false) {
  const locale = resolvedLocale.value
  if (!locale) {
    error.value = 'Please select or enter a target language.'
    return
  }
  loading.value = true
  error.value = ''
  // Not useAdminAction(): the error is shown inside the panel, which stays open to retry.
  try {
    const res = await $fetch<{ id: string; locale: string; updated: boolean; replacesLive: boolean }>('/api/v1/ai/translate', {
      method: 'POST',
      body: { contentItemId: props.contentItemId, targetLocale: locale, ...(manual ? { manual: true } : {}) },
    })
    if (res.updated && !res.replacesLive) {
      toast.add({
        title: 'Draft translation updated',
        description: 'Its earlier text is kept in the translation’s revision history.',
        color: 'info',
      })
    }
    if (res.replacesLive) {
      toast.add({
        title: 'New translation saved as a draft',
        description: 'The live translation is unchanged. Publishing this draft replaces it.',
        color: 'info',
      })
    }
    emit('translated', res.id, res.locale)
  } catch (e: unknown) {
    error.value = getErrorMessage(e, 'Translation failed. Please try again.')
  } finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="space-y-4">
    <p class="text-sm text-gray-500 dark:text-gray-400">
      <strong>Translate with AI</strong> turns the original page into a draft in the new language,
      linked to it. A live translation is never changed — re-translating one makes a new draft,
      and publishing that draft replaces it. <strong>Translate by hand</strong> makes the linked
      draft as a copy of the original for you to translate yourself (no AI).
    </p>

    <UFormField label="Target language">
      <USelect
        v-model="selectedLocale"
        :items="commonLocales"
        placeholder="Select a language…"
      />
    </UFormField>

    <UFormField v-if="selectedLocale === '__custom__'" label="Custom locale code" hint="e.g. pt-BR, zh-TW">
      <UInput v-model="customLocale" placeholder="en" />
    </UFormField>

    <p v-if="error" class="text-sm text-red-500 flex items-center gap-1.5">
      <UIcon name="i-lucide-alert-circle" class="w-4 h-4" />
      {{ error }}
    </p>

    <UAlert
      icon="i-lucide-info"
      color="info"
      variant="soft"
      size="sm"
      description="The translation is created as a draft. Review it before publishing."
    />

    <div class="flex justify-end gap-2 pt-2">
      <UButton variant="ghost" @click="emit('close')">Cancel</UButton>
      <UButton
        variant="outline"
        icon="i-lucide-pen-line"
        :loading="loading"
        :disabled="!resolvedLocale"
        @click="translate(true)"
      >
        Translate by hand
      </UButton>
      <UButton
        icon="i-lucide-languages"
        :loading="loading"
        :disabled="!resolvedLocale"
        @click="translate()"
      >
        Translate with AI
      </UButton>
    </div>
  </div>
</template>

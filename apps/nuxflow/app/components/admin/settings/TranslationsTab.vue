<script setup lang="ts">
import {
  parseSiteTranslations,
  SITE_TRANSLATIONS_KEY,
  type SiteLocaleTranslation,
  type SiteTranslations,
} from '#shared/lib/site-translations'
import type { SiteSettingsResponse } from '#shared/lib/site-settings-types'

interface TaxonomyWithTerms {
  id: string
  slug: string
  name: string
  terms: Array<{ slug: string; name: string }>
}

const { run, isRunning } = useAdminAction()
const saving = computed(() => isRunning('saveTranslations'))

const { data: settingsData, refresh } = await useFetch<SiteSettingsResponse>('/api/v1/settings', { server: false })
const defaultLocale = computed(() => (settingsData.value?.site?.locale || 'en').toLowerCase())

const taxonomies = ref<TaxonomyWithTerms[]>([])
const loadingTax = ref(false)

async function loadTaxonomies() {
  loadingTax.value = true
  try {
    const res = await $fetch<{ taxonomies: Array<{ id: string; slug: string; name: string }> }>('/api/v1/taxonomies')
    const list = await Promise.all(
      (res.taxonomies ?? []).map(async (tax) => {
        const termUrl: string = `/api/v1/taxonomies/${tax.id}/terms`
        const tRes = await $fetch<{ terms: Array<{ slug: string; name: string }> }>(termUrl).catch(() => ({ terms: [] }))
        return { ...tax, terms: tRes.terms ?? [] }
      }),
    )
    taxonomies.value = list
  }
  catch {
    taxonomies.value = []
  }
  finally {
    loadingTax.value = false
  }
}

onMounted(() => { void loadTaxonomies() })

const translations = ref<SiteTranslations>({})
const selectedLocale = ref('')
const newLocaleCode = ref('')

watch(() => settingsData.value, (val) => {
  if (!val) return
  translations.value = parseSiteTranslations(val.settings?.[SITE_TRANSLATIONS_KEY])
  const existing = Object.keys(translations.value)
  if (!selectedLocale.value && existing.length) {
    selectedLocale.value = existing[0]!
  }
}, { immediate: true })

const localeKeys = computed(() => Object.keys(translations.value).sort())

function ensureEntry(code: string): SiteLocaleTranslation {
  if (!translations.value[code]) {
    translations.value = { ...translations.value, [code]: {} }
  }
  return translations.value[code]!
}

function addLocale() {
  const code = newLocaleCode.value.trim().toLowerCase()
  if (!/^[a-z]{2,3}(?:-[a-z0-9]{2,8})?$/i.test(code) || code === defaultLocale.value) return
  ensureEntry(code)
  selectedLocale.value = code
  newLocaleCode.value = ''
}

function removeLocale(code: string) {
  const next = Object.fromEntries(Object.entries(translations.value).filter(([k]) => k !== code))
  translations.value = next
  selectedLocale.value = Object.keys(next)[0] ?? ''
}

const current = computed<SiteLocaleTranslation | null>(() => {
  if (!selectedLocale.value) return null
  return translations.value[selectedLocale.value] ?? null
})

function setField(field: 'siteName' | 'tagline' | 'seoTitle' | 'seoDescription', val: string) {
  if (!selectedLocale.value) return
  const entry = ensureEntry(selectedLocale.value)
  translations.value = {
    ...translations.value,
    [selectedLocale.value]: { ...entry, [field]: val },
  }
}

function setTaxonomyName(slug: string, val: string) {
  if (!selectedLocale.value) return
  const entry = ensureEntry(selectedLocale.value)
  translations.value = {
    ...translations.value,
    [selectedLocale.value]: {
      ...entry,
      taxonomies: { ...(entry.taxonomies ?? {}), [slug]: val },
    },
  }
}

function setTermName(taxSlug: string, termSlug: string, val: string) {
  if (!selectedLocale.value) return
  const entry = ensureEntry(selectedLocale.value)
  translations.value = {
    ...translations.value,
    [selectedLocale.value]: {
      ...entry,
      terms: { ...(entry.terms ?? {}), [`${taxSlug}:${termSlug}`]: val },
    },
  }
}

async function saveTranslations() {
  const cleaned = parseSiteTranslations(translations.value)
  await run(async () => {
    await $fetch<Record<string, unknown>>('/api/v1/settings', {
      method: 'PATCH',
      body: { settings: { [SITE_TRANSLATIONS_KEY]: cleaned } },
    })
    await refresh()
  }, { successTitle: 'Translations saved', errorTitle: "Couldn't save translations", key: 'saveTranslations' })
}
</script>

<template>
  <UCard>
    <template #header>
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 class="text-base font-semibold text-gray-900 dark:text-white">Site &amp; taxonomy translations</h2>
          <p class="text-xs text-gray-500 mt-0.5">
            Translate your site name, tagline, SEO defaults, and category/tag names for each extra language (default language: <code>{{ defaultLocale }}</code>).
          </p>
        </div>
        <UButton size="sm" :loading="saving" @click="saveTranslations">Save translations</UButton>
      </div>
    </template>

    <div class="space-y-5">
      <!-- Add / select language -->
      <div class="flex flex-wrap items-center gap-2">
        <UButton
          v-for="code in localeKeys"
          :key="code"
          size="xs"
          :variant="selectedLocale === code ? 'solid' : 'outline'"
          :color="selectedLocale === code ? 'primary' : 'neutral'"
          @click="selectedLocale = code"
        >
          {{ code.toUpperCase() }}
        </UButton>
        <form class="flex items-center gap-1.5 ml-auto" @submit.prevent="addLocale">
          <UInput v-model="newLocaleCode" size="xs" placeholder="Add language (e.g. es, fr, de)" class="w-48" aria-label="Language code" />
          <UButton type="submit" size="xs" variant="outline" icon="i-lucide-plus">Add</UButton>
        </form>
      </div>

      <p v-if="!current" class="text-sm text-gray-500 py-4 text-center">
        Add a language code above (such as <code>es</code> or <code>fr</code>) to translate your site name, SEO defaults, and categories/tags.
      </p>

      <div v-else class="space-y-5 border-t border-gray-100 dark:border-gray-800 pt-4">
        <div class="flex items-center justify-between">
          <span class="text-sm font-semibold text-gray-900 dark:text-white">Language: {{ selectedLocale.toUpperCase() }}</span>
          <UButton size="xs" variant="ghost" color="error" icon="i-lucide-trash-2" @click="removeLocale(selectedLocale)">Remove language</UButton>
        </div>

        <div class="grid gap-3 sm:grid-cols-2">
          <UFormField label="Site name" :hint="settingsData?.site?.name">
            <UInput
              :model-value="current.siteName ?? ''"
              class="w-full"
              :placeholder="settingsData?.site?.name || 'Translated site name'"
              @update:model-value="setField('siteName', String($event))"
            />
          </UFormField>
          <UFormField label="Tagline">
            <UInput
              :model-value="current.tagline ?? ''"
              class="w-full"
              placeholder="Translated tagline"
              @update:model-value="setField('tagline', String($event))"
            />
          </UFormField>
          <UFormField label="Default SEO title">
            <UInput
              :model-value="current.seoTitle ?? ''"
              class="w-full"
              placeholder="Translated default SEO title"
              @update:model-value="setField('seoTitle', String($event))"
            />
          </UFormField>
          <UFormField label="Default SEO description">
            <UInput
              :model-value="current.seoDescription ?? ''"
              class="w-full"
              placeholder="Translated default SEO description"
              @update:model-value="setField('seoDescription', String($event))"
            />
          </UFormField>
        </div>

        <div v-if="taxonomies.length" class="space-y-4 border-t border-gray-100 dark:border-gray-800 pt-4">
          <p class="text-sm font-semibold text-gray-900 dark:text-white">Categories, tags &amp; taxonomies</p>
          <div v-for="tax in taxonomies" :key="tax.id" class="rounded-lg border border-gray-200 dark:border-gray-800 p-3 space-y-3">
            <UFormField :label="`${tax.name} (${tax.slug})`">
              <UInput
                :model-value="current.taxonomies?.[tax.slug] ?? ''"
                size="sm"
                class="w-full"
                :placeholder="`Translated name for ${tax.name}`"
                @update:model-value="setTaxonomyName(tax.slug, String($event))"
              />
            </UFormField>
            <div v-if="tax.terms.length" class="grid gap-2 sm:grid-cols-2 pl-3 border-l-2 border-gray-100 dark:border-gray-800">
              <UFormField v-for="term in tax.terms" :key="term.slug" :label="term.name">
                <UInput
                  :model-value="current.terms?.[`${tax.slug}:${term.slug}`] ?? ''"
                  size="xs"
                  class="w-full"
                  :placeholder="term.name"
                  @update:model-value="setTermName(tax.slug, term.slug, String($event))"
                />
              </UFormField>
            </div>
          </div>
        </div>
        <p v-else-if="loadingTax" class="text-xs text-gray-400">Loading taxonomies…</p>
      </div>
    </div>
  </UCard>
</template>

<script setup lang="ts">
import { stripHtmlToPlainText } from '#shared/lib/html-text'
import type { ReadabilityResult } from '#shared/lib/editor-types'
const props = defineProps<{
  modelValue: {
    seoTitle?: string
    seoDescription?: string
    access?: string
    /** Write-only new password for a password-protected page. */
    pagePassword?: string
    /** Read-only: the page already has a password (it's never sent back). */
    hasPassword?: boolean
    canonicalUrl?: string
    focusKeyword?: string
    metaRobots?: string
    socialTitle?: string
    socialDescription?: string
    socialImage?: string
    schemaType?: string
  }
  title?: string
  slug?: string
  featuredImage?: string
  contentId?: string
  /** The page's public path once saved (a translation's or the homepage's differs from its slug). */
  publicPath?: string
  /** Rendered HTML of the page body, for the readability check below. Canvas pages (no
   * single HTML body) omit this — the readability card hides itself when absent. */
  bodyHtml?: string
  disabled?: boolean
}>()

const { can } = useSiteRole()
const isLocked = computed(() => Boolean(props.disabled) || !can('author'))

const emit = defineEmits<{ 'update:modelValue': [value: typeof props.modelValue] }>()

const local = reactive({
  seoTitle: props.modelValue.seoTitle ?? '',
  seoDescription: props.modelValue.seoDescription ?? '',
  access: props.modelValue.access ?? 'public',
  pagePassword: props.modelValue.pagePassword ?? '',
  canonicalUrl: props.modelValue.canonicalUrl ?? '',
  focusKeyword: props.modelValue.focusKeyword ?? '',
  metaRobots: props.modelValue.metaRobots ?? '',
  socialTitle: props.modelValue.socialTitle ?? '',
  socialDescription: props.modelValue.socialDescription ?? '',
  socialImage: props.modelValue.socialImage ?? '',
  schemaType: props.modelValue.schemaType ?? '',
})
watch(local, (v) => emit('update:modelValue', { ...v }))

// Keep local in sync when parent resets form (e.g. after data loads)
watch(() => props.modelValue, (v) => {
  if (v.seoTitle !== undefined) local.seoTitle = v.seoTitle
  if (v.seoDescription !== undefined) local.seoDescription = v.seoDescription
  if (v.access !== undefined) local.access = v.access
  if (v.pagePassword !== undefined) local.pagePassword = v.pagePassword
  if (v.canonicalUrl !== undefined) local.canonicalUrl = v.canonicalUrl ?? ''
  if (v.focusKeyword !== undefined) local.focusKeyword = v.focusKeyword ?? ''
  if (v.metaRobots !== undefined) local.metaRobots = v.metaRobots ?? ''
  if (v.socialTitle !== undefined) local.socialTitle = v.socialTitle ?? ''
  if (v.socialDescription !== undefined) local.socialDescription = v.socialDescription ?? ''
  if (v.socialImage !== undefined) local.socialImage = v.socialImage ?? ''
  if (v.schemaType !== undefined) local.schemaType = v.schemaType ?? ''
}, { deep: true })

const showPassword = ref(false)
const { run, isRunning } = useAdminAction()
const aiLoading = computed(() => isRunning('suggest'))
const aiStatus = useAiStatus()

const noteEditorAiChange = useNoteEditorAiChange()

async function suggestSeo() {
  const res = await run(() => $fetch<{ seoTitle: string; seoDescription: string }>('/api/v1/ai/seo-suggest', {
    method: 'POST',
    // contentId lets the server read the page's actual body (Canvas pages included),
    // rather than guessing from the title alone. Unsaved new items send the title only.
    body: { title: props.title || local.seoTitle, contentId: props.contentId || undefined },
  }), { errorTitle: "Couldn't generate SEO suggestions", key: 'suggest' })
  if (!res) return
  local.seoTitle = res.seoTitle
  local.seoDescription = res.seoDescription
  noteEditorAiChange({ kind: 'seo', summary: 'SEO title and description suggested by AI' })
}

const titleLength = computed(() => local.seoTitle.length)
const descLength = computed(() => local.seoDescription.length)

// Snippet preview values
// The real address, as a search result would show it: this site's host (the admin is on the
// site's own domain) and the page's public path.
const siteHost = useRequestURL().host
const previewUrl = computed(() => {
  const path = props.publicPath ?? (props.slug === 'home' ? '/' : `/${props.slug || 'page-slug'}`)
  return `${siteHost}${path === '/' ? '' : path}`
})
const previewTitle = computed(() => local.seoTitle || props.title || 'Page title')
const previewDesc = computed(() => local.seoDescription || 'Meta description will appear here…')
const socialPreviewTitle = computed(() => local.socialTitle || previewTitle.value)
const socialPreviewDesc = computed(() => local.socialDescription || previewDesc.value)
const socialPreviewImage = computed(() => local.socialImage || props.featuredImage || '')
const showShareImagePicker = ref(false)

const SCHEMA_AUTO = '__auto__'
const schemaOptions = [
  { value: SCHEMA_AUTO, label: 'Auto (based on content type)' },
  { value: 'Article', label: 'Article' },
  { value: 'BlogPosting', label: 'Blog post (BlogPosting)' },
  { value: 'NewsArticle', label: 'News article' },
  { value: 'HowTo', label: 'How-to guide' },
  { value: 'WebPage', label: 'Web page' },
  { value: 'AboutPage', label: 'About page' },
  { value: 'ContactPage', label: 'Contact page' },
  { value: 'Service', label: 'Service' },
]
const schemaSelectValue = computed({
  get: () => local.schemaType || SCHEMA_AUTO,
  set: (v: string) => { local.schemaType = v === SCHEMA_AUTO ? '' : v },
})

// Keyword presence check for focus keyword across title, description, slug, and body.
const keywordLower = computed(() => local.focusKeyword.trim().toLowerCase())
const keywordInTitle = computed(() =>
  keywordLower.value ? previewTitle.value.toLowerCase().includes(keywordLower.value) : null,
)
const keywordInDesc = computed(() =>
  keywordLower.value ? previewDesc.value.toLowerCase().includes(keywordLower.value) : null,
)
const keywordInSlug = computed(() =>
  keywordLower.value ? (props.slug ?? '').toLowerCase().replace(/[-_]+/g, ' ').includes(keywordLower.value) : null,
)
const keywordInBody = computed(() => {
  if (!keywordLower.value || !props.bodyHtml) return null
  const plain = stripHtmlToPlainText(props.bodyHtml).toLowerCase()
  return plain.includes(keywordLower.value)
})

const { data: tiersData } = can('author')
  ? await useFetch<{ tiers: { id: string; name: string; isActive?: boolean }[] }>('/api/v1/memberships', {
      default: () => ({ tiers: [] }),
    })
  : { data: ref<{ tiers: { id: string; name: string; isActive?: boolean }[] }>({ tiers: [] }) }

const accessOptions = computed(() => {
  const tiers = (tiersData.value?.tiers ?? [])
    .filter(t => t.isActive !== false || local.access === `tier:${t.id}`)
    .map(t => ({ value: `tier:${t.id}`, label: t.isActive === false ? `${t.name} (inactive)` : t.name }))
  return [
    { value: 'public', label: 'Public' },
    { value: 'members', label: 'Members only' },
    { value: 'password', label: 'Password protected' },
    ...(local.access === 'private' ? [{ value: 'private', label: 'Private (admin only)' }] : []),
    ...tiers,
  ]
})

// Nuxt UI's <USelect>/<SelectItem> reserves the empty string internally for "no
// selection / show placeholder" and throws at runtime if an actual item uses '' as its
// value ("A <SelectItem /> must have a value prop that is not an empty string"). Keep
// '' as the wire/DB representation of "no override" (unchanged elsewhere) but never hand
// the Select component that empty string directly — see metaRobotsSelectValue below.
const ROBOTS_DEFAULT = '__default__'

const robotsOptions = [
  { value: ROBOTS_DEFAULT, label: 'Default (inherit global setting)' },
  { value: 'index,follow', label: 'Index, Follow' },
  { value: 'noindex,follow', label: 'No index, Follow' },
  { value: 'noindex,nofollow', label: 'No index, No follow' },
  { value: 'index,nofollow', label: 'Index, No follow' },
]

const metaRobotsSelectValue = computed({
  get: () => local.metaRobots || ROBOTS_DEFAULT,
  set: (v: string) => { local.metaRobots = v === ROBOTS_DEFAULT ? '' : v },
})


const readabilityLoading = computed(() => isRunning('readability'))
const readability = ref<ReadabilityResult | null>(null)

async function checkReadability() {
  if (!props.bodyHtml) return
  readability.value = null
  readability.value = await run(() => $fetch<ReadabilityResult>('/api/v1/ai/readability', {
    method: 'POST',
    body: { html: props.bodyHtml },
  }), { errorTitle: "Couldn't check readability", key: 'readability' }) ?? null
}

const readabilityColor = computed(() => {
  const score = readability.value?.score ?? 0
  if (score >= 60) return 'text-green-600 dark:text-green-400'
  if (score >= 30) return 'text-amber-500'
  return 'text-red-500'
})
</script>

<template>
  <UCard>
    <template #header>
      <div class="flex items-center justify-between">
        <p class="text-sm font-semibold">SEO & Access</p>
        <UButton
          v-if="!isLocked"
          size="xs"
          variant="ghost"
          icon="i-lucide-sparkles"
          :loading="aiLoading"
          :disabled="!aiStatus.available.value"
          :title="aiStatus.available.value ? 'Suggest SEO title and description with AI' : aiStatus.message.value"
          @click="suggestSeo"
        >
          AI suggest
        </UButton>
      </div>
    </template>
    <fieldset :disabled="isLocked" class="m-0 min-w-0 border-0 p-0 space-y-4">

      <!-- Google snippet preview -->
      <div class="rounded-lg border border-gray-200 dark:border-gray-700 p-3 bg-white dark:bg-gray-950 space-y-0.5">
        <p class="text-[10px] font-semibold text-gray-400 uppercase tracking-wide mb-2">Search preview</p>
        <p class="text-[#1a0dab] dark:text-[#8ab4f8] text-sm font-medium leading-snug truncate">
          {{ previewTitle }}
        </p>
        <p class="text-[#006621] dark:text-[#4db274] text-xs truncate">
          {{ previewUrl }}
        </p>
        <p class="text-[#545454] dark:text-gray-400 text-xs leading-relaxed line-clamp-2">
          {{ previewDesc }}
        </p>
      </div>

      <UFormField label="SEO title" :hint="`${titleLength}/60`">
        <UInput v-model="local.seoTitle" :placeholder="title" maxlength="200" />
        <div class="mt-1 h-1 rounded-full bg-gray-100 dark:bg-gray-800 overflow-hidden">
          <div
            class="h-full rounded-full transition-all"
            :class="titleLength > 60 ? 'bg-red-400' : titleLength > 50 ? 'bg-yellow-400' : 'bg-primary-400'"
            :style="{ width: `${Math.min(titleLength / 60 * 100, 100)}%` }"
          />
        </div>
      </UFormField>

      <UFormField label="Meta description" :hint="`${descLength}/160`">
        <UTextarea v-model="local.seoDescription" class="w-full" :rows="3" maxlength="500" />
        <div class="mt-1 h-1 rounded-full bg-gray-100 dark:bg-gray-800 overflow-hidden">
          <div
            class="h-full rounded-full transition-all"
            :class="descLength > 160 ? 'bg-red-400' : descLength > 140 ? 'bg-yellow-400' : 'bg-primary-400'"
            :style="{ width: `${Math.min(descLength / 160 * 100, 100)}%` }"
          />
        </div>
      </UFormField>

      <UFormField label="Focus keyword" hint="Primary keyword for this page — checked across title, description, slug, and body">
        <UInput v-model="local.focusKeyword" placeholder="e.g. headless CMS" />
        <div v-if="local.focusKeyword" class="mt-1.5 flex flex-wrap gap-3 text-[11px]">
          <span :class="keywordInTitle ? 'text-green-600 dark:text-green-400' : 'text-amber-500'">
            <UIcon :name="keywordInTitle ? 'i-lucide-check' : 'i-lucide-x'" class="w-3 h-3 inline" />
            Title
          </span>
          <span :class="keywordInDesc ? 'text-green-600 dark:text-green-400' : 'text-amber-500'">
            <UIcon :name="keywordInDesc ? 'i-lucide-check' : 'i-lucide-x'" class="w-3 h-3 inline" />
            Description
          </span>
          <span :class="keywordInSlug ? 'text-green-600 dark:text-green-400' : 'text-amber-500'">
            <UIcon :name="keywordInSlug ? 'i-lucide-check' : 'i-lucide-x'" class="w-3 h-3 inline" />
            Slug
          </span>
          <span v-if="keywordInBody !== null" :class="keywordInBody ? 'text-green-600 dark:text-green-400' : 'text-amber-500'">
            <UIcon :name="keywordInBody ? 'i-lucide-check' : 'i-lucide-x'" class="w-3 h-3 inline" />
            Body
          </span>
        </div>
      </UFormField>

      <UFormField label="Canonical URL" hint="Override the canonical URL for this page (leave blank to use default)">
        <UInput v-model="local.canonicalUrl" placeholder="https://example.com/custom-path" />
      </UFormField>

      <UFormField label="Robots" hint="Override the global robots setting for this page">
        <USelect v-model="metaRobotsSelectValue" :items="robotsOptions" />
      </UFormField>

      <UFormField label="Schema type" hint="Structured data @type for search engines">
        <USelect v-model="schemaSelectValue" :items="schemaOptions" />
      </UFormField>

      <div class="pt-3 border-t border-gray-100 dark:border-gray-800 space-y-3">
        <p class="text-xs font-semibold text-gray-500 uppercase tracking-wide">Social sharing (Facebook / X)</p>
        <!-- Social card preview -->
        <div class="rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden bg-gray-50 dark:bg-gray-950">
          <div v-if="socialPreviewImage" class="aspect-[1.91/1] bg-gray-200 dark:bg-gray-800 overflow-hidden">
            <img :src="socialPreviewImage" :alt="socialPreviewTitle" class="w-full h-full object-cover">
          </div>
          <div class="p-2.5 space-y-0.5">
            <p class="text-[10px] uppercase tracking-wide text-gray-400 truncate">{{ siteHost }}</p>
            <p class="text-xs font-semibold text-gray-900 dark:text-white line-clamp-1">{{ socialPreviewTitle }}</p>
            <p class="text-[11px] text-gray-500 dark:text-gray-400 line-clamp-2">{{ socialPreviewDesc }}</p>
          </div>
        </div>

        <UFormField label="Share title" hint="Optional — defaults to SEO title">
          <UInput v-model="local.socialTitle" :placeholder="local.seoTitle || title || 'Same as SEO title'" maxlength="200" size="sm" />
        </UFormField>
        <UFormField label="Share description" hint="Optional — defaults to meta description">
          <UTextarea v-model="local.socialDescription" :placeholder="local.seoDescription || 'Uses the meta description'" :rows="2" maxlength="500" size="sm" class="w-full" />
        </UFormField>
        <UFormField label="Share image" hint="Optional — overrides the featured image when shared on social media">
          <div class="flex items-center gap-2">
            <UInput v-model="local.socialImage" placeholder="Uses featured image if blank" size="sm" class="flex-1" />
            <UButton size="xs" variant="outline" color="neutral" icon="i-lucide-image" @click="showShareImagePicker = true">Pick</UButton>
            <UButton v-if="local.socialImage" size="xs" variant="ghost" color="neutral" icon="i-lucide-x" aria-label="Clear share image" @click="local.socialImage = ''" />
          </div>
        </UFormField>
        <EditorMediaPicker
          v-if="showShareImagePicker"
          v-model:open="showShareImagePicker"
          accept="image"
          @select="(m: { url: string }) => { local.socialImage = m.url; showShareImagePicker = false }"
        />
      </div>

      <UFormField label="Content access" hint="Who can view this content">
        <USelect v-model="local.access" :items="accessOptions" />
      </UFormField>

      <UFormField
        v-if="local.access === 'password'"
        label="Page password"
        :hint="modelValue.hasPassword ? 'Set — type a new one to change it' : 'Required'"
        :help="'Share it with whoever should see this page (for example your client). Signed-in team members can always view it. Changing it asks everyone for the new one.'"
      >
        <UInput
          v-model="local.pagePassword"
          :type="showPassword ? 'text' : 'password'"
          autocomplete="new-password"
          :placeholder="modelValue.hasPassword ? '••••••••' : 'Choose a password'"
          class="w-full"
        >
          <template #trailing>
            <UButton
              variant="link"
              color="neutral"
              size="sm"
              :icon="showPassword ? 'i-lucide-eye-off' : 'i-lucide-eye'"
              :aria-label="showPassword ? 'Hide password' : 'Show password'"
              @click="showPassword = !showPassword"
            />
          </template>
        </UInput>
      </UFormField>

      <EditorLinkIdeas v-if="contentId && !isLocked" :content-id="contentId" :topic="local.focusKeyword" />

      <div v-if="bodyHtml" class="pt-2 border-t border-gray-100 dark:border-gray-800">
        <div class="flex items-center justify-between mb-2">
          <p class="text-xs font-semibold text-gray-500 uppercase tracking-wide">Readability</p>
          <UButton v-if="!isLocked" size="xs" variant="ghost" icon="i-lucide-sparkles" :loading="readabilityLoading" @click="checkReadability">
            AI check
          </UButton>
        </div>
        <div v-if="readability" class="space-y-2 text-sm">
          <div class="flex items-center gap-2">
            <span class="text-lg font-bold" :class="readabilityColor">{{ readability.score }}</span>
            <span class="text-xs text-gray-500">/ 100 · {{ readability.gradeLevel }}</span>
          </div>
          <p class="text-xs text-gray-500">{{ readability.summary }}</p>
          <ul v-if="readability.issues.length" class="space-y-2">
            <li v-for="(issue, i) in readability.issues" :key="i" class="text-xs bg-gray-50 dark:bg-gray-900 rounded-md p-2">
              <p class="text-gray-400 italic truncate">"{{ issue.excerpt }}"</p>
              <p class="text-gray-700 dark:text-gray-300 mt-0.5">{{ issue.suggestion }}</p>
            </li>
          </ul>
        </div>
      </div>
    </fieldset>
  </UCard>
</template>

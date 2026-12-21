<script setup lang="ts">
// The content editor's top-bar buttons for a saved item (homepage, translate, duplicate,
// revisions, preview, view). The work behind them is useContentEditorActions().
const props = defineProps<{
  isNew: boolean
  canEdit: boolean
  /** Set for a translation (no homepage or translate buttons). */
  sourceItemId?: string | null
  /** The stored status, not the drop-down's. */
  status?: string
  publicPath?: string
  /** The slug as typed (the View link) and as stored (the page-view count). */
  slug: string
  storedSlug?: string
  hasWorkingCopy: boolean
  isLive: boolean
  dirty: boolean
  /** useAdminAction()'s isRunning, for the buttons' spinners. */
  running: (key: string) => boolean
}>()

defineEmits<{
  homepage: []
  translate: []
  duplicate: []
  revisions: []
  previewLink: []
  preview: []
}>()

const siteRole = useSiteRole()
const aiStatus = useAiStatus()

const pageViewsUrl: string = '/api/v1/analytics/pages'
const { data: pageViewsData } = useFetch<{ readable: boolean; viewsByPath: Record<string, number> }>(pageViewsUrl, { server: false, lazy: true })
const pageViews = computed<number | null>(() => {
  if (props.isNew || !pageViewsData.value?.readable || props.storedSlug === undefined) return null
  const p = props.publicPath ?? `/${props.storedSlug}`
  return pageViewsData.value.viewsByPath[p] ?? 0
})
</script>

<template>
  <UButton
    v-if="!isNew && siteRole.can('editor') && !sourceItemId && slug !== 'home'"
    variant="ghost"
    size="sm"
    icon="i-lucide-home"
    title="Make this page what visitors see at your site's address"
    :loading="running('homepage')"
    @click="$emit('homepage')"
  >
    Set as homepage
  </UButton>
  <UButton
    v-if="!isNew && siteRole.can('editor') && !sourceItemId"
    variant="ghost"
    size="sm"
    icon="i-lucide-languages"
    :disabled="!aiStatus.available.value"
    :title="aiStatus.available.value ? 'Translate with AI' : aiStatus.message.value"
    @click="$emit('translate')"
  >
    Translate
  </UButton>
  <UButton
    v-if="!isNew && canEdit"
    variant="ghost"
    size="sm"
    icon="i-lucide-copy"
    :loading="running('duplicate')"
    title="Duplicate this page as a draft copy"
    @click="$emit('duplicate')"
  >
    Duplicate
  </UButton>
  <UButton v-if="!isNew" variant="ghost" size="sm" icon="i-lucide-history" @click="$emit('revisions')">
    Revisions
  </UButton>
  <UButton
    v-if="!isNew && canEdit"
    variant="outline"
    size="sm"
    icon="i-lucide-link"
    @click="$emit('previewLink')"
  >
    Preview link
  </UButton>
  <UBadge
    v-if="pageViews !== null && status === 'published'"
    color="neutral"
    variant="soft"
    size="sm"
    class="inline-flex items-center gap-1 tabular-nums"
    title="Page views in the last 30 days"
  >
    <UIcon name="i-lucide-chart-line" class="size-3.5 text-primary-500" />
    {{ pageViews.toLocaleString() }} views (30d)
  </UBadge>
  <UButton
    v-if="!isNew && status === 'published'"
    variant="outline"
    size="sm"
    icon="i-lucide-eye"
    :to="publicPath ?? `/${slug}`"
    target="_blank"
  >
    View
  </UButton>
  <!-- A live page with unpublished changes: Preview shows them, View shows the site. -->
  <UButton
    v-if="!isNew && canEdit && (status !== 'published' || hasWorkingCopy || (isLive && dirty))"
    data-testid="preview-button"
    variant="outline"
    size="sm"
    icon="i-lucide-eye"
    title="Opens a preview of the saved version; only you (and anyone you send the link to, for 48 hours) can see it"
    :loading="running('preview')"
    @click="$emit('preview')"
  >
    Preview
  </UButton>
</template>

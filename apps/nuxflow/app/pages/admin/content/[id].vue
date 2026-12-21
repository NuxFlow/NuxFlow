<script setup lang="ts">
// The content editor. This page wires the pieces together; the work lives in:
// - useContentEditorSession: filling the form, unsaved changes, autosave, Save/Publish/Update
// - useEditorMode: the Text / Canvas switch      - useEditorBackup: unsaved work kept in this browser
// - useContentAddress: the Slug box              - useContentEditorActions: the one-off buttons
// - useContentEditorAi: AI suggestions awaiting Keep/Discard, recorded with the next save
// - utils/content-editor-form.ts: the form's shape, filling it and the save request (unit-tested)
import type { ShopStatus } from '#shared/lib/shop-types'
import type { ContentTypesResponse } from '#shared/lib/content-type-types'
import { todayIn } from '@nuxflow/canvas/events'
import { renderTipTap } from '#shared/lib/render-tiptap'
import { stripHtmlToPlainText } from '#shared/lib/html-text'
import { slugify } from '#shared/lib/slug'
import { TRASH_DAYS } from '#shared/lib/content-trash'
import { applySeoPanelFields, createEditorForm, newProductForm, prefillFromCalendar, seoPanelFields, type ContentEditorItem } from '~/utils/content-editor-form'
definePageMeta({ layout: 'admin', middleware: ['auth'] })

const route = useRoute()
const router = useRouter()
const id = computed(() => route.params.id as string)
const isNew = computed(() => id.value === 'new')

// Dates are typed and shown in the site's time zone; only UTC instants are stored.
const siteTimeZone = await useSiteTimeZone()

// server: false — the content API requires auth; the SSR $fetch never carries the
// browser session cookie, so requireUserSession(event) throws and Nuxt marks the
// key as "handled" (with null data), silently preventing any client-side re-fetch.
// Skipping the server fetch entirely lets the client always fetch with its cookie.
const { data: item, error: loadError, refresh } = await useAsyncData(
  `content-${id.value}`,
  () => isNew.value ? Promise.resolve(null) : $fetch<ContentEditorItem>(`/api/v1/content/${id.value}`),
  { server: false },
)
// A saved item that hasn't arrived yet (fetched in the browser only, see above).
const loadingItem = computed(() => !isNew.value && !item.value && !loadError.value)

// Anyone else with this item open right now (a notice, not a lock). Only for a saved,
// editable item: there's nothing to clash over otherwise.
const { others: othersEditing } = useEditingPresence(computed(() => (!isNew.value && item.value && item.value.canEdit !== false) ? id.value : null))
const othersEditingText = computed(() => {
  const names = othersEditing.value.map(p => p.name || 'Someone')
  if (!names.length) return ''
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
})

// The team's note, kept apart from `item` (a shallow ref) so saving it shows straight away.
const teamNote = ref<{ text: string; byName: string | null; at: string } | null>(null)
watch(item, (v) => { teamNote.value = v?.internalNote ?? null }, { immediate: true })

// Filled by useContentEditorSession once the item arrives (or prefilled below for a new one).
const form = reactive(createEditorForm())

// Product prices are in the shop's currency. A new product reads it from Admin → Shop.
const shopCurrency = ref('GBP')

const activeTypeSlug = computed(() => {
  if (isNew.value) return (route.query.type as string) || 'page'
  return item.value?.typeSlug ?? 'page'
})

// The content type's own fields (Admin → Content types), shown in the Details panel.
const { data: contentTypesData } = useFetch<ContentTypesResponse>('/api/v1/content-types', { server: false })
const activeType = computed(() => contentTypesData.value?.types.find(t => t.slug === activeTypeSlug.value))
const fieldDefs = computed(() => activeType.value?.fields ?? [])
// "Post", "Event", a site's own "Property": for the title box and the details card.
const typeSingular = computed(() => {
  const name = activeType.value?.singularName || activeTypeSlug.value
  return name.charAt(0).toUpperCase() + name.slice(1)
})

// Podcast episodes (Settings → Podcast): items of the podcast's content type get an audio panel.
const { data: publicSite } = usePublicSite({ server: false })
const isEpisodeType = computed(() => Boolean(publicSite.value?.podcast) && publicSite.value?.podcast?.contentType === activeTypeSlug.value)

// Panels that only appear when the page holds a certain block (client proofing: a gallery
// that lets clients pick favourites shows their picks).
const hasAppointmentBlock = computed(() => !isNew.value && JSON.stringify(form.content ?? '').includes('canvas-appointment'))
const hasAvailabilityBlock = computed(() => !isNew.value && JSON.stringify(form.content ?? '').includes('canvas-availability'))
const hasProofingGallery = computed(() => !isNew.value && JSON.stringify(form.content ?? '').includes('"allowFavourites":true'))

// Tell the sidebar, once mounted: it has already rendered by the time this page's data arrives
// on the server, so setting it earlier would make the server and browser HTML disagree.
const editingType = useEditingContentType()
// Nothing until the item has loaded: its type isn't known yet, and "All content" lit for a
// moment before Posts was the wrong link (QA GAP-004).
const knownTypeSlug = computed(() => (loadingItem.value ? null : activeTypeSlug.value))
onMounted(() => { editingType.value = knownTypeSlug.value })
watch(knownTypeSlug, (slug) => { if (import.meta.client) editingType.value = slug })
onBeforeUnmount(() => { editingType.value = null })

// False when the server says this user can't change this item (an author opening someone
// else's item, or their own item after it was published, or a viewer) — autosave is paused
// and a notice is shown rather than letting every save fail.
const siteRole = useSiteRole()
const canEdit = computed(() => (isNew.value ? siteRole.can('author') : item.value?.canEdit !== false))

// In the Trash (content-trash.ts): read-only until restored, which brings it back as a draft.
const isTrashed = computed(() => item.value?.status === 'trashed')
const trashedUntil = computed(() => {
  const at = item.value?.trashedAt
  return at ? formatLocalDate(new Date(new Date(at).getTime() + TRASH_DAYS * 86_400_000).toISOString()) : null
})

// A new item's starting values, set before anything watches the form (so they aren't edits).
if (isNew.value && activeTypeSlug.value === 'product') {
  form.product = newProductForm()
  if (import.meta.client) {
    $fetch<ShopStatus>('/api/v1/shop').then((r) => { shopCurrency.value = r.settings.currency }).catch(() => null)
  }
}
if (isNew.value && prefillFromCalendar(form, route.query, { isEvent: activeTypeSlug.value === 'event', today: todayIn(siteTimeZone.value), slugFor: slugify })) {
  if (roleAtLeast((await fetchAdminAccess())?.role, 'editor')) form.status = 'scheduled'
}

const ai = useContentEditorAi()
const { editorMode, switchToCanvas, switchToTipTap, canvasEditorRef, flushCanvasEdits } = useEditorMode({
  form, isNew, canEdit, activeType,
  beforeSwitch: () => session.cancelAutosave(),
})
const session = useContentEditorSession({
  id, isNew, item, form, siteTimeZone, canEdit, activeTypeSlug, fieldDefs, shopCurrency, ai, flushCanvasEdits,
  forgetBackup: () => backup.forget(),
})
const {
  saving, lastSaved, saveError, dirty, itemVersion, savedStatus, workingCopy, isLive, mediaRemovedUnsaved,
  save, publish, onAiReview, onAiKept,
} = session
const backup = useEditorBackup({
  form, id, isNew, canEdit, dirty, itemVersion,
  typeSlug: activeTypeSlug,
  loaded: computed(() => Boolean(item.value)),
})
const {
  offered: offeredBackup, showOffer: showBackupOffer, savedSince: backupSavedSince,
  restore: restoreBackup, throwAway: throwAwayBackup,
} = backup
const { slugProblem, onSlugInput, onSlugBlur, fullAddress, addressWillRedirect, copyAddress } = useContentAddress({
  form, item, isNew, savedStatus,
  canonicalBase: computed(() => publicSite.value?.canonicalBase),
})
const { run: runAction, isRunning: isActionRunning } = useAdminAction()
const {
  restoreFromTrash, discardWorkingCopy, makeHomepage, openPreview, duplicatePage, copyPreviewLink, onRevisionRestored,
} = useContentEditorActions({ id, isNew, form, canEdit, session, refresh, forgetBackup: backup.forget, run: runAction })

// Readability check (SeoPanel) needs rendered HTML — only meaningful for a TipTap prose
// body; a Canvas page has no single HTML body to score, so this stays undefined for it and
// SeoPanel hides the readability card entirely (see its `v-if="bodyHtml"`).
const bodyHtml = computed(() => editorMode.value === 'tiptap' ? renderTipTap(form.content) : undefined)
// Plain text for AI term suggestions — the excerpt, else the prose body with tags stripped.
const bodyText = computed(() => form.excerpt || stripHtmlToPlainText(bodyHtml.value ?? ''))

const seoFields = computed(() => seoPanelFields(form))

useHead({ title: computed(() => form.title || `${isNew.value ? 'New' : 'Edit'} ${inSentence(typeSingular.value)}`) })

const showRevisions = ref(false)
const showTranslateModal = ref(false)
function onTranslated(newId: string) {
  showTranslateModal.value = false
  router.push(`/admin/content/${newId}`)
}

// Belt-and-suspenders: if the fetch hasn't fired yet when the component mounts
// (can happen in certain Nuxt 4 hydration edge cases), force it now.
onMounted(() => { if (!item.value && !isNew.value) refresh() })

// Below Tailwind's lg, where the sidebar's Publish card stacks under the editor. False during
// SSR and hydration, so the server and first client render agree.
const isNarrowScreen = ref(false)
let narrowQuery: MediaQueryList | undefined
function onNarrowChange() {
  isNarrowScreen.value = narrowQuery?.matches ?? false
}
// While a Canvas block's settings are open on a wide screen, the sidebar folds away and the
// save bar below takes its buttons: beside both the settings panel and the sidebar, the page
// preview was squeezed to a third of the screen (QA GAP-010).
const canvasSettingsOpen = ref(false)
const roomForCanvas = computed(() => canvasSettingsOpen.value && editorMode.value === 'canvas' && !isNarrowScreen.value)
onMounted(() => {
  narrowQuery = window.matchMedia('(max-width: 1023.98px)')
  onNarrowChange()
  narrowQuery.addEventListener('change', onNarrowChange)
})
onUnmounted(() => {
  narrowQuery?.removeEventListener('change', onNarrowChange)
})
</script>

<template>
  <div class="max-w-7xl mx-auto space-y-4">
    <UAlert
      v-if="loadError"
      color="error"
      variant="soft"
      icon="i-lucide-circle-alert"
      title="This item didn't load"
      :description="getErrorMessage(loadError, 'Could not load this item')"
      :actions="[{ label: 'Try again', color: 'error', variant: 'outline', onClick: () => refresh() }]"
    />
    <UAlert
      v-if="isTrashed"
      color="error"
      variant="subtle"
      icon="i-lucide-trash-2"
      title="This is in the Trash"
      data-testid="trashed-notice"
      :description="`It isn't on the site and can't be edited. ${trashedUntil ? `It will be deleted for good on ${trashedUntil}. ` : ''}Restore it to bring it back as a draft.`"
      :actions="item?.canRestore ? [{ label: 'Restore', icon: 'i-lucide-undo-2', color: 'error', variant: 'outline', loading: isActionRunning('restore'), onClick: restoreFromTrash }] : []"
    />
    <UAlert
      v-else-if="!canEdit"
      color="warning"
      variant="subtle"
      icon="i-lucide-lock"
      title="Read-only"
      :description="siteRole.can('author') ? 'Authors can only edit their own drafts and items in review. Ask an editor to make changes to this item.' : 'You have view-only access on this site.'"
    />
    <UAlert
      v-if="othersEditing.length && canEdit"
      color="info"
      variant="subtle"
      icon="i-lucide-users"
      :title="`${othersEditingText} ${othersEditing.length === 1 ? 'is' : 'are'} also editing this`"
      data-testid="editing-others"
      description="Changes save as you type, so whoever saves second is asked to copy their changes and reload. Agree who goes first."
    />
    <UAlert
      v-if="showBackupOffer && canEdit"
      color="warning"
      variant="subtle"
      icon="i-lucide-history"
      title="Unsaved changes found"
      :description="`This browser kept changes from ${formatLocalDateTime(new Date(offeredBackup!.savedAt).toISOString())} that weren't saved.${backupSavedSince ? ' The page has been saved since then, so restoring replaces those newer changes in this form.' : ''}`"
      :actions="[
        { label: 'Restore them', color: 'warning', variant: 'solid', onClick: restoreBackup },
        { label: 'Throw them away', color: 'neutral', variant: 'outline', onClick: throwAwayBackup },
      ]"
      data-testid="backup-offer"
    />
    <!--
      Until the item arrives, a placeholder rather than the empty form: an empty form read as
      "All changes saved" on a blank "Edit page" (QA GAP-004).
    -->
    <div v-if="loadingItem" class="space-y-4" aria-busy="true" data-testid="editor-loading">
      <span class="sr-only">Loading…</span>
      <div class="flex items-center justify-between gap-3">
        <USkeleton class="h-8 w-48" />
        <USkeleton class="h-8 w-64" />
      </div>
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div class="lg:col-span-2 space-y-3">
          <USkeleton class="h-12 w-full" />
          <USkeleton class="h-8 w-2/3" />
          <USkeleton class="h-96 w-full" />
        </div>
        <div class="space-y-3">
          <USkeleton class="h-48 w-full" />
          <USkeleton class="h-32 w-full" />
        </div>
      </div>
    </div>
    <template v-else>
    <!-- Top bar -->
    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div class="flex items-center gap-3">
        <UButton :to="`/admin/content?type=${activeTypeSlug}`" variant="ghost" icon="i-lucide-arrow-left" size="sm" aria-label="Back to the list" />
        <EditorSaveStatus :saving="saving" :error="saveError" :last-saved="lastSaved" :dirty="dirty" :is-new="isNew" :not-live="Boolean(workingCopy)" :media-removed="mediaRemovedUnsaved" />
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <EditorModeSwitch :mode="editorMode" :disabled="!canEdit" @tiptap="switchToTipTap" @canvas="switchToCanvas" />
        <EditorItemActions
          :is-new="isNew"
          :can-edit="canEdit"
          :source-item-id="item?.sourceItemId"
          :status="item?.status"
          :public-path="item?.publicPath"
          :slug="form.slug"
          :stored-slug="item?.slug"
          :has-working-copy="Boolean(workingCopy)"
          :is-live="isLive"
          :dirty="dirty"
          :running="isActionRunning"
          @homepage="makeHomepage"
          @translate="showTranslateModal = true"
          @duplicate="duplicatePage"
          @revisions="showRevisions = !showRevisions"
          @preview-link="copyPreviewLink"
          @preview="openPreview"
        />
      </div>
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <!-- Main editor column -->
      <div class="min-w-0 space-y-3" :class="roomForCanvas ? 'lg:col-span-3' : 'lg:col-span-2'">
        <!-- The test id is on a wrapper: extra attributes on this UInput upset hydration. -->
        <div data-testid="content-title">
          <UInput
            v-model="form.title"
            :placeholder="`${typeSingular} title`"
            size="xl"
            :disabled="!canEdit"
            class="text-2xl font-bold"
          />
        </div>

        <UFormField label="Slug" :error="slugProblem ?? undefined">
          <!-- Tidied when you leave the field (spaces → dashes, lowercase), the rule the server applies. -->
          <UInput v-model="form.slug" size="sm" class="font-mono" :disabled="!canEdit" @update:model-value="onSlugInput(String($event ?? ''))" @blur="onSlugBlur" />
          <div v-if="fullAddress" class="mt-1 flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
            <span class="truncate font-mono" data-testid="full-address">{{ fullAddress }}</span>
            <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-copy" aria-label="Copy address" @click="copyAddress" />
          </div>
          <p v-if="item?.sourceItemId" class="mt-1 text-xs text-gray-500 dark:text-gray-400">A translation's address follows the original's.</p>
          <p v-else-if="addressWillRedirect" class="mt-1 text-xs text-amber-700 dark:text-amber-400" data-testid="address-redirect-note">
            Once this is live, the old address will send visitors here automatically.
          </p>
        </UFormField>

        <!-- overflow-clip, not hidden: hidden would stop the Canvas toolbar and settings panel sticking. -->
        <div class="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-800 overflow-clip">
          <!-- TipTap rich-text editor -->
          <EditorContentEditor v-if="editorMode === 'tiptap'" v-model="form.content" :readonly="!canEdit" />

          <!-- Canvas block editor (@nuxflow/canvas) -->
          <component
            :is="resolveComponent('CanvasContentEditor')"
            v-else-if="editorMode === 'canvas'"
            ref="canvasEditorRef"
            v-model="form.content"
            :readonly="!canEdit"
            :ai-instruction="ai.instruction"
            @ai-review="onAiReview"
            @ai-kept="onAiKept"
            @save="canEdit && !saving && save()"
            @settings-open="(open: boolean) => { canvasSettingsOpen = open }"
          />
        </div>
      </div>

      <!-- Sidebar -->
      <div v-show="!roomForCanvas" class="min-w-0 space-y-4" data-testid="editor-sidebar">
        <EditorPublishControls
          :model-value="{ status: form.status, scheduledAt: form.scheduledAt, unpublishAt: form.unpublishAt, publishedAt: form.publishedAt, authorId: form.authorId }"
          :authors="item?.authors"
          :saving="saving"
          :time-zone="siteTimeZone"
          :readonly="!canEdit"
          :saved-status="isNew ? undefined : (savedStatus ?? undefined)"
          :working-copy="workingCopy"
          :discarding="isActionRunning('discard')"
          :error="saveError"
          @update:model-value="v => { form.status = v.status; form.scheduledAt = v.scheduledAt; form.unpublishAt = v.unpublishAt; form.publishedAt = v.publishedAt; form.authorId = v.authorId }"
          @save="save()"
          @publish="publish()"
          @discard="discardWorkingCopy()"
        />

        <EditorInternalNote
          v-if="!isNew && item"
          :item-id="id"
          :note="teamNote"
          :can-note="Boolean(item.canNote)"
          @saved="n => { teamNote = n }"
        />

        <!-- This item's other language versions -->
        <EditorLanguagesCard :item-id="id" :is-new="isNew" :item="item" @linked="refresh()" />

        <EditorSeoPanel
          :model-value="seoFields"
          :title="form.title"
          :slug="form.slug"
          :featured-image="form.ogImage"
          :public-path="item?.slug === form.slug ? item?.publicPath : undefined"
          :content-id="isNew ? undefined : id"
          :body-html="bodyHtml"
          :disabled="!canEdit"
          @update:model-value="v => applySeoPanelFields(form, v)"
        />

        <EditorCommentsCard v-if="item?.typeHasComments" v-model="form.allowComments" :disabled="!canEdit" />

        <UCard v-if="isEpisodeType">
          <EditorPodcastPanel v-model="form.podcast" :disabled="!canEdit" />
        </UCard>

        <UCard v-if="hasAppointmentBlock && activeTypeSlug !== 'event'">
          <EditorAppointmentPanel v-model:intake-form-id="form.intakeFormId" :disabled="!canEdit" />
        </UCard>

        <!-- Bookings data behind these blocks is editor+ (people's details). -->
        <UCard v-if="hasAvailabilityBlock && siteRole.can('editor')">
          <EditorAvailabilityPanel :item-id="id" :disabled="!canEdit" />
        </UCard>

        <UCard v-if="hasProofingGallery && siteRole.can('editor')">
          <EditorGalleryPicksPanel :item-id="id" />
        </UCard>

        <UCard v-if="fieldDefs.length">
          <EditorCustomFieldsPanel v-model="form.fields" :defs="fieldDefs" :disabled="!canEdit" />
        </UCard>

        <!-- Event Settings Panel. A disabled fieldset switches off every control inside for
             people who can't edit this item (the panel has no read-only mode of its own). -->
        <fieldset v-if="activeTypeSlug === 'event'" :disabled="!canEdit" class="m-0 min-w-0 border-0 p-0">
        <EditorEventSettingsPanel
          v-model:event-start-at="form.eventStartAt"
          v-model:event-end-at="form.eventEndAt"
          v-model:event-all-day="form.eventAllDay"
          v-model:event-location="form.eventLocation"
          v-model:event-url="form.eventUrl"
          v-model:event-rsvp-enabled="form.eventRsvpEnabled"
          v-model:event-rsvp-capacity="form.eventRsvpCapacity"
          v-model:event-rsvp-closes-at="form.eventRsvpClosesAt"
          v-model:event-recurrence="form.eventRecurrence"
          v-model:event-price="form.eventPrice"
          v-model:event-currency="form.eventCurrency"
          v-model:event-cancel-hours="form.eventCancelHours"
          v-model:event-passes-allowed="form.eventPassesAllowed"
          v-model:event-pass-credits="form.eventPassCredits"
          v-model:event-teacher-id="form.eventTeacherId"
          v-model:event-room-id="form.eventRoomId"
          v-model:event-rsvp-close-hours="form.eventRsvpCloseHours"
          v-model:event-reminder-hours="form.eventReminderHours"
          v-model:event-second-reminder-hours="form.eventSecondReminderHours"
          v-model:event-status="form.eventStatus"
          v-model:intake-form-id="form.intakeFormId"
          :time-zone="siteTimeZone"
          :item-id="isNew ? undefined : (item?.sourceItemId ?? id)"
          :is-translation="Boolean(item?.sourceItemId)"
        />
        </fieldset>

        <fieldset v-if="form.product" :disabled="!canEdit" class="m-0 min-w-0 border-0 p-0">
          <EditorProductSettingsPanel
            v-model:product="form.product"
            :currency="shopCurrency"
            :saved="!isNew"
          />
        </fieldset>

        <!-- Excerpt & featured image -->
        <EditorDetailsCard
          v-model:excerpt="form.excerpt"
          v-model:image="form.ogImage"
          v-model:alt="form.featuredAlt"
          v-model:focal-x="form.featuredFocalX"
          v-model:focal-y="form.featuredFocalY"
          :type-singular="typeSingular"
          :disabled="!canEdit"
        />

        <EditorTermPicker
          v-model="form.termIds"
          :content-type="activeTypeSlug"
          :disabled="!canEdit"
          :title="form.title"
          :body-text="bodyText"
        />

        <UCard v-if="!isNew">
          <EditorRelatedContent :content-id="id" />
        </UCard>

        <EditorRevisionHistory
          v-if="showRevisions && !isNew"
          :content-id="id"
          :can-edit="canEdit"
          :saved-version="itemVersion"
          @restored="onRevisionRestored"
        />
      </div>
    </div>

    <!--
      Below lg the Publish card sits under the whole editor, a long scroll away on a Canvas
      page. Rendered only when narrow (not just hidden), so wide screens have one set of
      these buttons and one save status. Also while a Canvas block's settings are open, when
      the sidebar folds away to give the page room (roomForCanvas). The negative offsets cancel <main>'s padding.
    -->
    <div
      v-if="(isNarrowScreen || roomForCanvas) && canEdit"
      class="sticky -bottom-4 md:-bottom-6 z-20 -mx-4 -mb-4 md:-mx-6 md:-mb-6 flex items-center justify-between gap-3 px-4 py-2 bg-white dark:bg-gray-900 border-t border-gray-200 dark:border-gray-800"
      data-testid="editor-save-bar"
    >
      <EditorSaveStatus class="min-w-0 truncate" :saving="saving" :error="saveError" :last-saved="lastSaved" :dirty="dirty" :is-new="isNew" :not-live="Boolean(workingCopy)" :media-removed="mediaRemovedUnsaved" />
      <div class="flex shrink-0 gap-2">
        <UButton variant="outline" size="sm" :loading="saving" @click="save()">
          {{ form.status === 'draft' ? 'Save draft' : 'Save' }}
        </UButton>
        <UButton v-if="siteRole.can('editor')" size="sm" :loading="saving" @click="publish()">
          {{ form.status === 'scheduled' ? 'Schedule' : (isLive && form.status === 'published' ? 'Update' : 'Publish') }}
        </UButton>
        <!-- Authors can't publish; the side card's Submit for review, here too. -->
        <UButton v-else-if="form.status !== 'review'" size="sm" :loading="saving" data-testid="save-bar-submit-review" @click="form.status = 'review'; save()">
          Submit for review
        </UButton>
      </div>
    </div>
    </template>

    <!-- Translate modal -->
    <UModal v-model:open="showTranslateModal" title="Translate">
      <template #body>
        <EditorTranslateModal
          v-if="!isNew"
          :content-item-id="id"
          :source-locale="item?.locale"
          :existing-locales="(item?.languages ?? []).flatMap(l => l.locale ? [l.locale] : [])"
          @translated="(newId: string) => onTranslated(newId)"
          @close="showTranslateModal = false"
        />
      </template>
    </UModal>
  </div>
</template>

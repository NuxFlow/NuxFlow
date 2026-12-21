import type { CustomFieldDef } from '#shared/lib/custom-fields'
import { utcToZoned } from '@nuxflow/canvas/events'
import { getBlockDefinition } from '@nuxflow/canvas'
import { autosaveWouldDropMedia } from '~/utils/editor-media-guard'
import { prePublishProblems } from '~/utils/prepublish-check'
import {
  buildContentSaveBody, fillEditorForm, isEmptyBody, withWorkingCopy,
  type ContentEditorForm, type ContentEditorItem, type WorkingCopyInfo,
} from '~/utils/content-editor-form'
import type { ContentEditorAi } from './useContentEditorAi'

interface ContentEditorSessionOptions {
  id: Ref<string>
  isNew: Ref<boolean>
  item: Ref<ContentEditorItem | null | undefined>
  form: ContentEditorForm
  siteTimeZone: Ref<string>
  canEdit: Ref<boolean>
  activeTypeSlug: Ref<string>
  fieldDefs: Ref<CustomFieldDef[]>
  shopCurrency: Ref<string>
  ai: ContentEditorAi
  /** Flushes the Canvas editor's debounced edits into `form.content` (useEditorMode). */
  flushCanvasEdits: () => Promise<void>
  /** Clears the copy of unsaved work kept in this browser (useEditorBackup). */
  forgetBackup: () => void
}

interface SaveOptions {
  autosave?: boolean
  // Update: put a live page's working copy on the site (no effect on other pages).
  apply?: boolean
}

/**
 * The content editor's link to the stored item: filling the form when the item loads,
 * unsaved-change tracking, autosave, Save/Publish/Update and their version checks.
 *
 * Not useAdminAction(): autosave reports its state inline next to the back button
 * (saving / saved at / the error), not as a toast every 10 seconds.
 */
export function useContentEditorSession(opts: ContentEditorSessionOptions) {
  const { id, isNew, item, form, siteTimeZone, canEdit, ai } = opts

  const saving = ref(false)
  const lastSaved = ref<Date | null>(null)
  const saveError = ref('')

  // The version this tab last saw — sent with every save so a change made elsewhere (another
  // tab, another person, a scheduled publish, a revision restore) is refused, not overwritten.
  const itemVersion = ref<number | null>(null)
  const versionConflict = ref(false)
  // The status (and publish-on date) as stored. Autosave always sends these, so changing the
  // Status drop-down only takes effect when someone presses Save or Publish — it used to be
  // autosaved 10 s later, publishing or archiving a page nobody had confirmed.
  const savedStatus = ref<string | null>(null)
  const savedScheduledAt = ref<string | undefined>(undefined)
  // A live page's working copy (MYSTUFF/plan/21): on a published page every save goes here,
  // and only Update puts it on the site. Null when there's nothing waiting.
  const workingCopy = ref<WorkingCopyInfo | null>(null)
  const isLive = computed(() => !isNew.value && savedStatus.value === 'published')
  // Set when Update was refused because the live page changed since the working copy began.
  const liveChangedVersion = ref<number | null>(null)

  // Unsaved edits: warns before leaving the page (a new item is never autosaved, and autosave
  // waits 10 s), and cleared by every successful save.
  const dirty = ref(false)
  // Counts edits, so a save only marks the form clean if nothing was typed while it ran.
  let editCount = 0
  // Set while a save writes its result back into the form (new status, stock baseline,
  // password flag) — those aren't edits, and used to count as unsaved changes after Publish.
  let applyingSaveResult = false
  // A status picked in the drop-down but not yet saved (see savedStatus).
  const statusPending = computed(() => !isNew.value && savedStatus.value !== null && form.status !== savedStatus.value)

  let autoSaveTimer: ReturnType<typeof setTimeout> | undefined
  function cancelAutosave() {
    clearTimeout(autoSaveTimer)
  }

  // The form as it was when it last had no unsaved changes (loaded or saved).
  let cleanFormJson: string | null = null
  function rememberClean() {
    nextTick(() => {
      if (!dirty.value) cleanFormJson = JSON.stringify(form)
    })
  }
  watch(dirty, (now) => {
    if (!now) rememberClean()
  })

  // ── Filling the form ────────────────────────────────────────────────────────
  // Populate (once) when the async data resolves — works for both SSR hydration
  // and CSR fetches. A flag prevents overwriting edits the user has already made.
  // We cannot rely on item.value being set at setup time: when the SSR payload is absent
  // (auth middleware can't verify the session server-side on Cloudflare Workers, so the
  // page falls back to CSR), item.value is undefined even after the await.
  let formSeeded = false
  watch(item, (loaded) => {
    if (!loaded || formSeeded) return
    formSeeded = true
    workingCopy.value = loaded.draft
      ? { version: loaded.draft.version, updatedAt: loaded.draft.updatedAt, authorName: loaded.draft.authorName }
      : null
    itemVersion.value = loaded.version ?? null
    savedStatus.value = loaded.status ?? 'draft'
    versionConflict.value = false
    const val = withWorkingCopy(loaded)
    fillEditorForm(form, val, siteTimeZone.value)
    savedScheduledAt.value = form.scheduledAt
    if (val.shopCurrency) opts.shopCurrency.value = val.shopCurrency
    // Filling the form from the server isn't an edit: no unsaved-changes warning, no autosave.
    nextTick(() => {
      dirty.value = false
      cancelAutosave()
      rememberClean()
    })
  }, { immediate: true })

  // The body as last saved (or loaded), for the autosave media check below.
  const lastSavedContent = ref<unknown>(null)
  const mediaRemovedUnsaved = ref(false)
  watch(item, (loaded) => {
    if (loaded && lastSavedContent.value === null) lastSavedContent.value = loaded.content
  }, { immediate: true })

  /**
   * Fill the form again from the next load (after a revision restore, a discarded working
   * copy or a homepage swap) — otherwise the editor keeps showing the old text and the next
   * autosave writes it back.
   */
  function reseed(o?: { forgetSavedBody?: boolean }) {
    formSeeded = false
    if (o?.forgetSavedBody) lastSavedContent.value = null
  }

  // ── Autosave ────────────────────────────────────────────────────────────────
  watch(form, () => {
    if (!canEdit.value || applyingSaveResult) return
    if (isNew.value) {
      if (form.title || !isEmptyBody(form.content)) dirty.value = true
      return // don't auto-save before first explicit save
    }
    if (!formSeeded) return // don't auto-save while initial data is still loading
    editCount++
    dirty.value = true
    if (ai.reviewing.value) return
    if (versionConflict.value) return
    // Never autosave an empty body over stored content (an editor switch, or a slip): only an
    // explicit Save can do that.
    if (isEmptyBody(form.content) && !isEmptyBody(item.value?.content)) return
    // Nor one with fewer pictures/videos than the last save (QA BUG-006): Save still can.
    mediaRemovedUnsaved.value = autosaveWouldDropMedia(form.content, lastSavedContent.value)
    cancelAutosave()
    if (mediaRemovedUnsaved.value) return
    autoSaveTimer = setTimeout(() => save(undefined, { autosave: true }), 10_000)
  })

  useUnsavedChangesGuard(() => dirty.value)

  // ── Saving ──────────────────────────────────────────────────────────────────
  // One save at a time. Two at once (an autosave firing while Save or Publish was running)
  // both sent the same expectedVersion, so the second was refused as "changed somewhere
  // else" and autosave stopped. A save asked for while one runs waits for it, then goes.
  let saveInFlight: Promise<void> | null = null
  async function save(overrideStatus?: string, saveOpts?: SaveOptions) {
    cancelAutosave()
    while (saveInFlight) await saveInFlight.catch(() => {})
    const run = saveNow(overrideStatus, saveOpts)
    saveInFlight = run
    try {
      await run
    }
    finally {
      if (saveInFlight === run) saveInFlight = null
    }
  }

  /** Stops autosave and waits for any save already running. */
  async function waitForSaves() {
    cancelAutosave()
    while (saveInFlight) await saveInFlight.catch(() => {})
  }

  /** The problem that stops this save before anything is sent, if any. */
  function saveProblem(toWorkingCopy: boolean): string | null {
    if (ai.reviewing.value) return 'Keep or discard the AI suggestion first.'
    if (!form.title.trim()) return 'Add a title before saving.'
    // A new page password is only sent when it takes effect (never kept in a working copy).
    if (!toWorkingCopy && form.access === 'password' && !form.hasPassword && !form.pagePassword) {
      return 'Enter a password for this page (under Content access) before saving.'
    }
    if (opts.activeTypeSlug.value === 'product' && form.product?.variants.some(v => v.priceMinor < 0)) {
      return 'Product price must be 0 or greater.'
    }
    return null
  }

  async function saveNow(overrideStatus?: string, saveOpts?: SaveOptions) {
    // An item that didn't load leaves the form empty; never save that over it.
    if (!isNew.value && !item.value) return
    // A save queued behind another one that hit a version conflict must not try again.
    if (versionConflict.value && !isNew.value) return
    await opts.flushCanvasEdits()
    // Autosave keeps the stored status, and a scheduled item's stored publish-on date:
    // when something goes live (or comes down) is only decided by pressing Save or Publish.
    const keepStoredStatus = Boolean(saveOpts?.autosave && !isNew.value && savedStatus.value)
    const statusToSend = overrideStatus ?? (keepStoredStatus ? savedStatus.value! : form.status)
    const scheduledAtToSend = keepStoredStatus && savedStatus.value === 'scheduled' ? savedScheduledAt.value : form.scheduledAt
    // On a live page that stays live, everything but Update goes to the working copy.
    const toWorkingCopy = isLive.value && statusToSend === 'published' && !saveOpts?.apply
    const problem = saveProblem(toWorkingCopy)
    if (problem) {
      saveError.value = problem
      return
    }
    const newPassword = !toWorkingCopy && form.access === 'password' && form.pagePassword ? form.pagePassword : undefined
    saving.value = true
    saveError.value = ''
    const editsAtStart = editCount
    const wasNew = isNew.value
    try {
      const sentAi = ai.snapshot()
      const body = buildContentSaveBody(form, {
        timeZone: siteTimeZone.value,
        status: statusToSend,
        scheduledAt: scheduledAtToSend,
        isNew: isNew.value,
        autosave: Boolean(saveOpts?.autosave),
        storedPublishedAt: item.value?.publishedAt,
        storedAuthorId: item.value?.authorId,
        includeFields: opts.fieldDefs.value.length > 0,
        newPassword,
        aiAssist: ai.forSave(),
        expectedVersion: itemVersion.value,
        toWorkingCopy,
        workingCopyVersion: workingCopy.value?.version ?? null,
        applyDraft: Boolean(saveOpts?.apply),
      })
      if (isNew.value) {
        const result = await $fetch<{ id: string }>('/api/v1/content', {
          method: 'POST',
          body: { ...body, typeSlug: opts.activeTypeSlug.value },
        })
        dirty.value = false
        opts.forgetBackup()
        ai.afterSave(sentAi)
        await navigateTo(`/admin/content/${result.id}`, { replace: true })
      }
      else {
        // A plain `string` URL: /api/v1/content/:id has sibling routes under content/[id]/,
        // which collapses a template-literal URL's allowed methods to GET (CLAUDE.md, `$fetch`
        // typing pitfalls).
        const contentUrl: string = `/api/v1/content/${id.value}`
        const result = await $fetch<{ id: string; version: number; draft?: { version: number; updatedAt: string } | null }>(contentUrl, { method: 'PATCH', body })
        itemVersion.value = result.version
        lastSaved.value = new Date()
        lastSavedContent.value = body.content
        mediaRemovedUnsaved.value = false
        liveChangedVersion.value = null
        workingCopy.value = result.draft
          ? { version: result.draft.version, updatedAt: result.draft.updatedAt, authorName: null }
          : null
        savedStatus.value = body.status
        savedScheduledAt.value = scheduledAtToSend
        ai.afterSave(sentAi)
        applyingSaveResult = true
        // Stock just saved is the new starting point for the next change (sent as a difference).
        // A working copy isn't saved stock: its difference is applied at Update.
        if (form.product && !toWorkingCopy) for (const v of form.product.variants) v.stockWas = v.stock
        if (overrideStatus) form.status = overrideStatus
        // Just went live with no date set: show when, without a reload (QA GAP-004).
        if (body.status === 'published' && !form.publishedAt && !toWorkingCopy) {
          form.publishedAt = utcToZoned(new Date().toISOString(), siteTimeZone.value) || undefined
        }
      }
      if (newPassword) {
        applyingSaveResult = true
        form.hasPassword = true
        // Cleared only if nobody typed a different one while the save was in flight.
        if (form.pagePassword === newPassword) form.pagePassword = ''
      }
      if (!wasNew) {
        // Clean only if nothing was typed while the save ran and no status change is waiting
        // (otherwise leaving the page now would lose it without a warning).
        dirty.value = editCount !== editsAtStart || statusPending.value
        if (!dirty.value) opts.forgetBackup()
      }
    }
    catch (e: unknown) {
      onSaveFailed(e, Boolean(saveOpts?.apply))
    }
    finally {
      saving.value = false
      if (applyingSaveResult) {
        // The form watcher runs before the next tick; the writes above aren't edits.
        await nextTick()
        applyingSaveResult = false
      }
    }
  }

  function onSaveFailed(e: unknown, apply: boolean) {
    const status = getErrorStatus(e)
    const conflictData = (e as { data?: { data?: { code?: string; currentVersion?: number } } }).data?.data
    if (status === 409 && apply && conflictData?.code !== 'draft_conflict' && conflictData?.currentVersion) {
      // Update refused: the live page changed since this working copy began. The working copy
      // is kept; publish() asks whether to replace the live page with it.
      liveChangedVersion.value = conflictData.currentVersion
    }
    else if (status === 409 && conflictData?.code === 'draft_conflict') {
      versionConflict.value = true
      cancelAutosave()
      saveError.value = 'These changes were saved somewhere else since you opened the page (another tab, or another person). Copy anything you need, then reload to see them.'
    }
    else if (status === 409 && !isNew.value) {
      // Someone (or something) saved a newer version. Stop autosaving rather than keep failing.
      versionConflict.value = true
      cancelAutosave()
      saveError.value = 'This page was changed somewhere else (another tab, another person, or a scheduled publish). Copy anything you need, then reload to see the latest version.'
    }
    else saveError.value = getErrorMessage(e, 'Failed to save. Please try again.')
  }

  // Before a page first goes live: a list of things worth fixing (prepublish-check.ts, audit
  // F5). Warnings only; "Publish anyway" carries on. Not asked on Update of a live page.
  async function confirmPrePublish(): Promise<boolean> {
    const problems = prePublishProblems({
      content: form.content,
      seoDescription: form.seoDescription,
      excerpt: form.excerpt,
      ogImage: form.ogImage,
      fieldDefs: opts.fieldDefs.value,
      fields: form.fields as Record<string, unknown>,
      blockFields: type => getBlockDefinition(type)?.fields,
      variantPrices: form.product?.variants.map(v => v.priceMinor) ?? null,
    })
    if (!problems.length) return true
    const scheduling = form.status === 'scheduled'
    return await useConfirm().confirm({
      title: scheduling ? 'Before you schedule this' : 'Before you publish',
      description: 'A few things you might want to fix first:',
      items: problems,
      confirmLabel: scheduling ? 'Schedule anyway' : 'Publish anyway',
      cancelLabel: 'Go back and fix',
      color: 'primary',
    })
  }

  async function publish() {
    if (savedStatus.value !== 'published' && !await confirmPrePublish()) return
    await save(form.status === 'scheduled' ? 'scheduled' : 'published', { apply: true })
    if (liveChangedVersion.value === null) return
    const replace = await useConfirm().confirm({
      title: 'The live page has changed',
      description: 'Someone changed the live page since you started (another person, an import, or a scheduled task). Update replaces it with your version, including anything they changed. To check first, open History and compare.',
      confirmLabel: 'Replace with my version',
    })
    if (!replace) {
      saveError.value = 'Not updated yet: the live page changed since you started. Your changes are kept.'
      return
    }
    itemVersion.value = liveChangedVersion.value
    await save('published', { apply: true })
  }

  // ── AI review (the Canvas editor's ai-review / ai-kept events) ──────────────
  function onAiReview(active: boolean) {
    ai.reviewing.value = active
    if (active) return
    saveError.value = ''
    // Discard puts the page back as it was; if nothing else changed, there's nothing unsaved
    // (it used to leave "Unsaved changes" and a leave-page prompt, QA GAP-017).
    nextTick(() => {
      if (dirty.value && cleanFormJson !== null && JSON.stringify(form) === cleanFormJson) {
        dirty.value = false
        cancelAutosave()
      }
    })
  }

  function onAiKept(info: { kind: 'generate' | 'edit'; instruction: string; summary: string }) {
    ai.pending.value = info
    if (!isNew.value) save()
  }

  // Ctrl/Cmd+S saves (keys pressed inside the Canvas frame arrive as the editor's `save` event).
  function onSaveShortcut(e: KeyboardEvent) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault()
      if (canEdit.value && !saving.value) save()
    }
  }
  onMounted(() => window.addEventListener('keydown', onSaveShortcut))
  onUnmounted(() => {
    cancelAutosave()
    window.removeEventListener('keydown', onSaveShortcut)
  })

  return {
    saving, lastSaved, saveError, dirty, itemVersion, versionConflict, savedStatus, workingCopy,
    isLive, statusPending, mediaRemovedUnsaved,
    save, publish, waitForSaves, cancelAutosave, reseed, onAiReview, onAiKept,
  }
}

export type ContentEditorSession = ReturnType<typeof useContentEditorSession>

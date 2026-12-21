import type { ContentEditorForm } from '~/utils/content-editor-form'
import type { ContentEditorSession } from './useContentEditorSession'

interface ContentEditorActionsOptions {
  id: Ref<string>
  isNew: Ref<boolean>
  form: ContentEditorForm
  canEdit: Ref<boolean>
  session: ContentEditorSession
  refresh: () => Promise<void>
  forgetBackup: () => void
  run: ReturnType<typeof useAdminAction>['run']
}

/** The content editor's one-off buttons, each going through useAdminAction(). */
export function useContentEditorActions(opts: ContentEditorActionsOptions) {
  const { id, isNew, form, canEdit, session, refresh, run } = opts
  // A plain `string` URL for every /api/v1/content/:id call (CLAUDE.md, `$fetch` typing pitfalls).
  const contentUrl = (): string => `/api/v1/content/${id.value}`

  // In the Trash (content-trash.ts): restoring brings it back as a draft.
  async function restoreFromTrash() {
    const url = contentUrl()
    await run(async () => {
      const res = await $fetch<{ slug: string, slugChanged: boolean }>(url, { method: 'PATCH', body: { restore: true } })
      await refresh()
      return res
    }, {
      key: 'restore',
      successTitle: res => res.slugChanged ? `Restored as a draft at /${res.slug}` : 'Restored as a draft',
      errorTitle: "Couldn't restore it",
    })
  }

  // Throws away a live page's working copy and goes back to what's on the site.
  async function discardWorkingCopy() {
    const ok = await useConfirm().confirm({
      title: 'Discard changes?',
      description: 'Everything changed since the page was last updated is thrown away, and the editor shows the live page again.',
      confirmLabel: 'Discard changes',
      color: 'error',
    })
    if (!ok) return
    await run(async () => {
      await session.waitForSaves()
      await $fetch<{ id: string; version: number }>(contentUrl(), { method: 'PATCH', body: { discardDraft: true } })
      session.workingCopy.value = null
      session.reseed()
      await refresh()
      session.dirty.value = false
      opts.forgetBackup()
      session.saveError.value = ''
      session.versionConflict.value = false
    }, { successTitle: 'Changes discarded', errorTitle: "Couldn't discard the changes", key: 'discard' })
  }

  // The homepage is the item with the slug `home`; this swaps it in (the old one is kept as a
  // draft, `previous-home`) and publishes it.
  async function makeHomepage() {
    const ok = await useConfirm().confirm({
      title: 'Make this the homepage?',
      description: 'It becomes what visitors see at your site address and is published. The current homepage is kept as a draft called "Previous home".',
      confirmLabel: 'Make homepage',
    })
    if (!ok) return
    await run(async () => {
      // On a live page this is Update too: the homepage swap writes the live page.
      await session.save(undefined, { apply: true })
      const url: string = `/api/v1/content/${id.value}/make-homepage`
      await $fetch<Record<string, unknown>>(url, { method: 'POST' })
      session.reseed()
      session.dirty.value = false
      await refresh()
    }, { successTitle: 'This is now your homepage', errorTitle: "Couldn't make it the homepage", key: 'homepage' })
  }

  // A draft isn't on the site yet: open it through a preview link instead of a 404.
  async function openPreview() {
    if (!canEdit.value) return
    const tab = window.open('about:blank', '_blank')
    await run(async () => {
      await session.save()
      const result = await $fetch<{ url: string }>(`/api/v1/content/${id.value}/preview-link`, { method: 'POST' })
      if (tab) tab.location.href = result.url
      else window.open(result.url, '_blank')
    }, { errorTitle: "Couldn't open a preview", key: 'preview' })
  }

  async function duplicatePage() {
    if (isNew.value) return
    // The copy is made from what's stored, so unsaved edits used to be left behind without a
    // word (QA GAP-004). A draft is saved first; a live page's copy is the live version.
    const workingCopy = session.workingCopy.value
    const live = form.status === 'published' || Boolean(workingCopy)
    if (session.dirty.value || (live && workingCopy)) {
      const ok = await useConfirm().confirm({
        title: live ? 'Duplicate the live page?' : 'Save your changes, then duplicate?',
        description: live
          ? "The copy is made from the live page, without the changes you haven't published yet."
          : 'The copy is made from the saved page, so your changes are saved first.',
        confirmLabel: live ? 'Duplicate live page' : 'Save and duplicate',
      })
      if (!ok) return
      if (!live) await session.save()
    }
    await run(async () => {
      const dupUrl: string = `/api/v1/content/${id.value}/duplicate`
      const res = await $fetch<{ id: string }>(dupUrl, { method: 'POST' })
      await navigateTo(`/admin/content/${res.id}`)
    }, { successTitle: 'Page duplicated as draft', errorTitle: "Couldn't duplicate page", key: 'duplicate' })
  }

  async function copyPreviewLink() {
    await run(async () => {
      const result = await $fetch<{ url: string }>(`/api/v1/content/${id.value}/preview-link`, { method: 'POST' })
      await navigator.clipboard.writeText(result.url)
    }, { successTitle: 'Preview link copied — valid for 48 hours', errorTitle: "Couldn't create preview link" })
  }

  // The form is filled from the item once; after a restore it has to be filled again, or the
  // editor keeps showing the old text and the next autosave writes it back over the restored version.
  async function onRevisionRestored() {
    session.reseed({ forgetSavedBody: true })
    await refresh()
  }

  return { restoreFromTrash, discardWorkingCopy, makeHomepage, openPreview, duplicatePage, copyPreviewLink, onRevisionRestored }
}

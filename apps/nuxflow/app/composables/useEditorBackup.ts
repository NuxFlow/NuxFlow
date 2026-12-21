import { backupDiffers, clearEditorBackup, editorBackupKey, readEditorBackup, writeEditorBackup, type EditorBackup } from '~/utils/editor-backup'
import type { ContentEditorForm } from '~/utils/content-editor-form'

interface EditorBackupOptions {
  form: ContentEditorForm
  id: Ref<string>
  isNew: Ref<boolean>
  typeSlug: Ref<string>
  /** Whether the item has arrived (the copy is only offered once it has). */
  loaded: Ref<boolean>
  canEdit: Ref<boolean>
  dirty: Ref<boolean>
  itemVersion: Ref<number | null>
}

/**
 * Unsaved work kept in this browser (editor-backup.ts, audit F2). Written a second after
 * each edit while there are unsaved changes, cleared by a save, and offered back when the
 * item is opened again.
 */
export function useEditorBackup(opts: EditorBackupOptions) {
  const { form, id, isNew, canEdit, dirty, itemVersion } = opts
  const formData = form as unknown as Record<string, unknown>

  const key = computed(() => import.meta.client ? editorBackupKey(window.location.host, id.value, opts.typeSlug.value) : '')
  // A copy found on opening, offered back until restored or thrown away.
  const offered = ref<EditorBackup | null>(null)
  let timer: ReturnType<typeof setTimeout> | undefined

  function writeNow() {
    clearTimeout(timer)
    if (!key.value || !dirty.value || !canEdit.value) return
    writeEditorBackup(localStorage, key.value, formData, isNew.value ? null : itemVersion.value)
  }

  function forget() {
    clearTimeout(timer)
    if (key.value) clearEditorBackup(localStorage, key.value)
  }

  watch(form, () => {
    if (!dirty.value || offered.value) return // never overwrite a copy not yet looked at
    clearTimeout(timer)
    timer = setTimeout(writeNow, 1000)
  })

  // The copy is shown once the item has loaded, and only if it holds something the page doesn't.
  const showOffer = computed(() => Boolean(offered.value) && (isNew.value || opts.loaded.value)
    && backupDiffers(offered.value!, formData))
  const savedSince = computed(() => Boolean(offered.value?.baseVersion) && itemVersion.value !== null
    && offered.value!.baseVersion !== itemVersion.value)

  function restore() {
    const copy = offered.value
    if (!copy) return
    offered.value = null
    Object.assign(form, copy.form)
  }

  function throwAway() {
    offered.value = null
    forget()
  }

  // Leaving or hiding the tab writes at once (the second's wait could lose the last words).
  function onPageHide() {
    writeNow()
  }
  onMounted(() => {
    offered.value = readEditorBackup(localStorage, key.value)
    window.addEventListener('pagehide', onPageHide)
  })
  onBeforeUnmount(() => {
    writeNow()
    window.removeEventListener('pagehide', onPageHide)
  })

  return { offered, showOffer, savedSince, restore, throwAway, forget }
}

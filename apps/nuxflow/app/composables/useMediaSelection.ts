import type { MediaItem } from '#shared/lib/media-types'

interface MediaSelectionOptions {
  action: ReturnType<typeof useAdminAction>
  /** The listing's response: a new page or filter clears the selection. */
  data: Ref<unknown>
  canManage: () => boolean
  refresh: () => Promise<void>
}

/** Selecting files, then moving or deleting them together (editor+, like one file). */
export function useMediaSelection(opts: MediaSelectionOptions) {
  const { run } = opts.action

  const selectedIds = ref(new Set<string>())
  watch(opts.data, () => { selectedIds.value = new Set() })
  function toggleFile(id: string) {
    const next = new Set(selectedIds.value)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    selectedIds.value = next
  }
  function clearSelection() {
    selectedIds.value = new Set()
  }

  const bulkFolder = ref<string | null>(null)

  async function moveFilesToFolder(ids: string[], folderId: string | null) {
    if (!ids.length) return
    await run(async () => {
      for (const id of ids) {
        const url: string = `/api/v1/media/${id}`
        await $fetch<Record<string, unknown>>(url, { method: 'PATCH', body: { folderId } })
      }
      clearSelection()
      await opts.refresh()
      return ids.length
    }, { key: 'bulk', successTitle: n => `Moved ${n} file${n === 1 ? '' : 's'}`, errorTitle: "Couldn't move every file" })
  }

  async function bulkMove() {
    await moveFilesToFolder([...selectedIds.value], bulkFolder.value)
  }

  // Onto a folder in the sidebar (AdminMediaFolderSidebar reads these ids on drop).
  function onMediaDragStart(e: DragEvent, file: MediaItem) {
    if (!opts.canManage() || !e.dataTransfer) return
    // Dragging a selected file moves the whole selection; otherwise just that file.
    const ids = selectedIds.value.has(file.id) ? [...selectedIds.value] : [file.id]
    e.dataTransfer.setData('application/x-nuxflow-media-ids', JSON.stringify(ids))
    e.dataTransfer.effectAllowed = 'move'
  }

  // Never forced: a file still used on a page or in the settings is kept, and said so —
  // delete those one at a time, where the panel shows where each is used.
  async function bulkDelete() {
    const ids = [...selectedIds.value]
    const ok = await useConfirm().confirm({
      title: `Delete ${ids.length} file${ids.length === 1 ? '' : 's'}?`,
      description: 'Files still used on a page or in your settings are kept. This can\'t be undone.',
      confirmLabel: 'Delete',
    })
    if (!ok) return
    await run(async () => {
      let deleted = 0
      let inUse = 0
      for (const id of ids) {
        const url: string = `/api/v1/media/${id}`
        try {
          await $fetch<Record<string, unknown>>(url, { method: 'DELETE' })
          deleted++
        }
        catch (err) {
          if (getErrorStatus(err) === 409) inUse++
          else throw err
        }
      }
      await opts.refresh()
      return { deleted, inUse }
    }, {
      key: 'bulk',
      successTitle: r => `Deleted ${r.deleted} file${r.deleted === 1 ? '' : 's'}${r.inUse ? ` — ${r.inUse} still in use, kept` : ''}`,
      errorTitle: "Couldn't delete every file",
    })
  }

  return { selectedIds, toggleFile, clearSelection, bulkFolder, moveFilesToFolder, bulkMove, onMediaDragStart, bulkDelete }
}

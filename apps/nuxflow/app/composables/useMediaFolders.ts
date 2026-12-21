import type { MediaFolder } from '#shared/lib/media-types'

// The "Inside" choice for a folder at the top level (a select can't hold null).
const TOP_FOLDER = '__top__'

interface MediaFoldersOptions {
  action: ReturnType<typeof useAdminAction>
  folders: Ref<MediaFolder[]>
  selectedFolderId: Ref<string | null | undefined>
  refresh: () => Promise<void>
  refreshFolders: () => Promise<void>
}

/** Making, renaming, moving and deleting media folders (editor+). */
export function useMediaFolders(opts: MediaFoldersOptions) {
  const { run } = opts.action
  const { folders, selectedFolderId } = opts

  const creatingFolder = ref(false)
  const newFolderName = ref('')
  const folderSidebar = ref<{ focusInput: () => void } | null>(null)

  async function createFolder() {
    const name = newFolderName.value.trim()
    if (!name) return
    await run(async () => {
      // Inside the folder being looked at, if any.
      const parentId = typeof selectedFolderId.value === 'string' ? selectedFolderId.value : null
      await $fetch<Record<string, unknown>>('/api/v1/media/folders', { method: 'POST', body: { name, parentId } })
      newFolderName.value = ''
      creatingFolder.value = false
      await opts.refreshFolders()
    }, { errorTitle: "Couldn't create folder", key: 'createFolder' })
  }

  function startCreatingFolder() {
    creatingFolder.value = true
    nextTick(() => folderSidebar.value?.focusInput())
  }

  function cancelCreatingFolder() {
    creatingFolder.value = false
    newFolderName.value = ''
  }

  // Renaming or moving a folder (POST /api/v1/media/folders with action: 'update').
  const editingFolder = ref<{ id: string; name: string; parentId: string } | null>(null)
  // Anywhere but inside itself.
  const editParentOptions = computed(() => {
    const e = editingFolder.value
    if (!e) return []
    const blocked = folderAndInside(folders.value, e.id)
    return [
      { label: 'At the top', value: TOP_FOLDER },
      ...folderTree(folders.value).filter(r => !blocked.has(r.folder.id)).map(r => ({ label: r.path, value: r.folder.id })),
    ]
  })

  function startEditFolder(id: string) {
    const f = folders.value.find(x => x.id === id)
    if (f) editingFolder.value = { id: f.id, name: f.name, parentId: f.parentId ?? TOP_FOLDER }
  }

  async function saveFolder() {
    const e = editingFolder.value
    if (!e || !e.name.trim()) return
    const ok = await run(async () => {
      await $fetch<Record<string, unknown>>('/api/v1/media/folders', {
        method: 'POST',
        body: { action: 'update', id: e.id, name: e.name.trim(), parentId: e.parentId === TOP_FOLDER ? null : e.parentId },
      })
      await opts.refreshFolders()
      return true
    }, { successTitle: 'Folder saved', errorTitle: "Couldn't save the folder", key: 'saveFolder' })
    if (ok) editingFolder.value = null
  }

  async function deleteFolder(id: string) {
    const ok = await useConfirm().confirm({
      title: 'Delete this folder?',
      description: 'Its files and folders move up into the folder it was in (or out of any folder, if it was at the top).',
      confirmLabel: 'Delete',
    })
    if (!ok) return
    await run(async () => {
      await $fetch<Record<string, unknown>>(`/api/v1/media/folders/${id}`, { method: 'DELETE' })
      if (selectedFolderId.value === id) selectedFolderId.value = undefined
      await opts.refresh()
    }, { errorTitle: "Couldn't delete folder", key: `deleteFolder:${id}` })
  }

  return {
    creatingFolder, newFolderName, folderSidebar, createFolder, startCreatingFolder, cancelCreatingFolder,
    editingFolder, editParentOptions, startEditFolder, saveFolder, deleteFolder,
  }
}

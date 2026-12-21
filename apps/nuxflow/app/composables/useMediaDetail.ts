import type { MediaItem } from '#shared/lib/media-types'
import type { MediaDetailForm } from '~/types/admin-forms'

interface MediaDetailOptions {
  action: ReturnType<typeof useAdminAction>
  refresh: () => Promise<void>
}

function formFor(file: MediaItem): MediaDetailForm {
  return {
    originalName: file.originalName ?? '',
    altText: file.altText ?? '',
    caption: file.caption ?? '',
    folderId: file.folderId ?? null,
    focalX: file.focalX ?? null,
    focalY: file.focalY ?? null,
  }
}

/** Where a file is still used, in words for the delete warning ('' when nowhere). */
function usageText(usage: MediaItem['usage']): string {
  if (!usage) return ''
  const parts: string[] = []
  if (usage.items.length) {
    const titles = usage.items.slice(0, 3).map(i => `"${i.title}"`).join(', ')
    parts.push(`${usage.items.length} page${usage.items.length === 1 ? '' : 's'} (${titles}${usage.items.length > 3 ? '…' : ''})`)
  }
  if (usage.settings.length) parts.push('your site settings (such as the logo or share image)')
  return parts.join(' and ')
}

/** The media library's file panel: details, alt text, replacing and deleting one file. */
export function useMediaDetail(opts: MediaDetailOptions) {
  const { run, isRunning } = opts.action

  const showDetail = ref(false)
  const detail = ref<MediaItem | null>(null)
  const detailForm = ref<MediaDetailForm>({ originalName: '', altText: '', caption: '', folderId: null, focalX: null, focalY: null })
  const detailLoading = ref(false)
  const savingDetail = computed(() => isRunning('saveDetail'))
  const deletingDetail = computed(() => isRunning('deleteFile'))
  const replacingDetail = computed(() => isRunning('replaceFile'))
  const detailAiLoading = computed(() => isRunning('detailAlt'))

  async function openDetail(file: MediaItem) {
    detail.value = file
    detailForm.value = formFor(file)
    showDetail.value = true

    // The list projection (`GET /api/v1/media`) deliberately excludes `metadata` (EXIF) to
    // keep the grid payload small — fetch the full row here so the detail modal can show it.
    detailLoading.value = true
    try {
      const full = await $fetch<MediaItem>(`/api/v1/media/${file.id}`)
      // Guard against the user opening a different file before this resolves.
      if (detail.value?.id === file.id) detail.value = full
    }
    catch {
      // Keep the list-projection fallback already applied above — worst case, EXIF
      // just doesn't show for this file.
    }
    finally {
      detailLoading.value = false
    }
  }

  async function generateDetailAltText() {
    if (!detail.value) return
    const mediaId = detail.value.id
    const res = await run(() => $fetch<{ altText: string }>('/api/v1/ai/alt-text', {
      method: 'POST',
      body: { mediaId },
    }), { errorTitle: "Couldn't generate alt text", key: 'detailAlt' })
    if (res) detailForm.value = { ...detailForm.value, altText: res.altText }
  }

  async function saveDetail() {
    if (!detail.value) return
    const target = detail.value
    const form = detailForm.value
    await run(async () => {
      const url: string = `/api/v1/media/${target.id}`
      await $fetch<Record<string, unknown>>(url, {
        method: 'PATCH',
        body: {
          originalName: form.originalName.trim() || target.originalName,
          altText: form.altText || null,
          caption: form.caption || null,
          folderId: form.folderId,
          focalX: form.focalX,
          focalY: form.focalY,
        },
      })
      await opts.refresh()
      showDetail.value = false
    }, { errorTitle: "Couldn't save changes", key: 'saveDetail' })
  }

  async function replaceDetailFile(nextFile: File) {
    if (!detail.value) return
    const target = detail.value
    await run(async () => {
      const fd = new FormData()
      await appendFileWithVariants(fd, nextFile)
      const url: string = `/api/v1/media/${target.id}/replace`
      await $fetch<Record<string, unknown>>(url, { method: 'POST', body: fd })
      await opts.refresh()
      const fullUrl: string = `/api/v1/media/${target.id}`
      const full = await $fetch<MediaItem>(fullUrl)
      detail.value = full
      detailForm.value = { ...detailForm.value, originalName: full.originalName }
    }, { successTitle: 'File replaced', errorTitle: "Couldn't replace file", key: 'replaceFile' })
  }

  async function deleteFile() {
    if (!detail.value) return
    const target = detail.value
    // The full row (opened in the panel) says where the file is used; deleting it breaks those.
    const where = usageText(target.usage)
    const used = Boolean(where)
    const ok = await useConfirm().confirm({
      title: `Delete "${target.originalName}"?`,
      description: used
        ? `It's still used on ${where}. Those places will show a broken image or link. This can't be undone.`
        : 'This cannot be undone.',
      confirmLabel: used ? 'Delete anyway' : 'Delete',
    })
    if (!ok) return
    await run(async () => {
      await $fetch<Record<string, unknown>>(`/api/v1/media/${target.id}`, { method: 'DELETE', query: used ? { force: '1' } : undefined })
      showDetail.value = false
      await opts.refresh()
    }, { errorTitle: "Couldn't delete file", key: 'deleteFile' })
  }

  return {
    showDetail, detail, detailForm, detailLoading, savingDetail, deletingDetail, replacingDetail, detailAiLoading,
    openDetail, generateDetailAltText, saveDetail, replaceDetailFile, deleteFile,
  }
}

// One file failing (too big, storage full) doesn't stop the rest: each is tried, and the
// ones that didn't go are named. Files over the 20 MB limit are refused before uploading.
export const MAX_UPLOAD_MB = 20

/** A file in the upload under way, with how far it has gone. */
export interface UploadRow {
  key: string
  name: string
  size: number
  state: 'waiting' | 'sending' | 'processing' | 'done' | 'failed'
  fraction: number
  error?: string
}

interface MediaUploadOptions {
  action: ReturnType<typeof useAdminAction>
  /** New files go into the folder being looked at, if it's a real folder. */
  selectedFolderId: Ref<string | null | undefined>
  refresh: () => Promise<void>
}

/** The media library's uploads: the Upload button, dropped files and a progress bar per file. */
export function useMediaUpload(opts: MediaUploadOptions) {
  const { run, isRunning } = opts.action
  const uploading = computed(() => isRunning('upload'))
  const fileInput = ref<HTMLInputElement>()

  // Cleared when the next upload starts (QA GAP-012: a big file showed only a spinner).
  const uploadRows = ref<UploadRow[]>([])
  const uploadSummary = computed(() => {
    const rows = uploadRows.value
    const finished = rows.filter(r => r.state === 'done' || r.state === 'failed').length
    return { finished, total: rows.length }
  })
  function setRow(key: string, patch: Partial<UploadRow>) {
    uploadRows.value = uploadRows.value.map(r => (r.key === key ? { ...r, ...patch } : r))
  }

  async function uploadFiles(fileList: File[]) {
    uploadRows.value = fileList.map((f, i) => ({ key: `${i}:${f.name}`, name: f.name, size: f.size, state: 'waiting', fraction: 0 }))
    await run(async () => {
      const failed: string[] = []
      let done = 0
      for (const [i, file] of fileList.entries()) {
        const key = `${i}:${file.name}`
        if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
          failed.push(`${file.name} (over ${MAX_UPLOAD_MB} MB)`)
          setRow(key, { state: 'failed', error: `Over ${MAX_UPLOAD_MB} MB` })
          continue
        }
        try {
          setRow(key, { state: 'sending' })
          const fd = new FormData()
          await appendFileWithVariants(fd, file)
          const result = await postFormWithProgress<{ id: string }>('/api/v1/media/upload', fd, (fraction) => {
            setRow(key, fraction >= 1 ? { state: 'processing', fraction: 1 } : { fraction })
          })
          const folderId = opts.selectedFolderId.value
          if (folderId !== undefined && folderId !== null) {
            const url: string = `/api/v1/media/${result.id}`
            await $fetch<Record<string, unknown>>(url, { method: 'PATCH', body: { folderId } })
          }
          done++
          setRow(key, { state: 'done', fraction: 1 })
        }
        catch (err) {
          failed.push(`${file.name} (${getErrorMessage(err, 'failed')})`)
          setRow(key, { state: 'failed', error: getErrorMessage(err, 'Failed') })
        }
      }
      await opts.refresh()
      if (failed.length) throw new Error(`${done} uploaded; these didn't: ${failed.slice(0, 5).join(', ')}${failed.length > 5 ? '…' : ''}`)
      return done
    }, { errorTitle: "Some files weren't uploaded", successTitle: n => `Uploaded ${n} file${n === 1 ? '' : 's'}`, key: 'upload' })
  }

  async function handleUpload(e: Event) {
    const input = e.target as HTMLInputElement
    if (!input.files?.length) return
    await uploadFiles(Array.from(input.files))
    if (fileInput.value) fileInput.value.value = ''
  }

  async function onDrop(e: DragEvent) {
    e.preventDefault()
    const dropped = Array.from(e.dataTransfer?.files ?? [])
    if (!dropped.length) return
    await uploadFiles(dropped)
  }

  function chooseFiles() {
    fileInput.value?.click()
  }

  return { uploading, fileInput, uploadRows, uploadSummary, handleUpload, onDrop, chooseFiles }
}

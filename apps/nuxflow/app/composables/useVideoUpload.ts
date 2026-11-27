/**
 * Owns the Cloudflare Stream upload flow used by media/videos.vue: supports single or
 * multi-file queued uploads, live progress, cancellation via AbortController, and
 * immediate cleanup of failed/cancelled uploads from both D1 and Cloudflare Stream.
 */
export function useVideoUpload(onUploaded?: () => Promise<void> | void) {
  const toast = useToast()
  const { uploadFileViaTus } = useVideoUploadXhr()

  const uploading = ref(false)
  const progress = ref(0)
  const statusText = ref('')
  const streamError = ref<string | null>(null)
  const queueInfo = ref<{ current: number; total: number; filename: string } | null>(null)

  let activeController: AbortController | null = null
  let cancelRequested = false

  function cancel() {
    cancelRequested = true
    activeController?.abort()
  }

  async function cleanupFailedUpload(videoId: string) {
    try {
      const url: string = `/api/v1/media/video/${videoId}`
      await $fetch<Record<string, unknown>>(url, { method: 'DELETE' })
    } catch {
      // Best-effort — if Stream or D1 is unreachable, the 24h cleanup job still catches it.
    }
  }

  async function uploadOne(file: File, index: number, total: number): Promise<boolean> {
    progress.value = 0
    queueInfo.value = { current: index + 1, total, filename: file.name }
    const prefix = total > 1 ? `(${index + 1}/${total}) ` : ''
    statusText.value = `${prefix}Preparing ${file.name}…`
    let createdId: string | null = null

    try {
      const { id, uploadUrl, uid } = await $fetch<{ id: string; uid: string; uploadUrl: string }>('/api/v1/media/video/token', {
        method: 'POST',
        body: { title: file.name, size: file.size },
      })
      createdId = id

      if (cancelRequested) {
        await cleanupFailedUpload(createdId)
        return false
      }

      statusText.value = `${prefix}Uploading ${file.name}…`
      activeController = new AbortController()
      await uploadFileViaTus(
        uploadUrl,
        file,
        (p) => {
          progress.value = p.percent
          statusText.value = `${prefix}Uploading ${file.name}: ${p.percent}% (${formatBytes(p.loaded)} of ${formatBytes(p.total)})`
        },
        undefined,
        activeController.signal,
      )

      statusText.value = `${prefix}Registering ${file.name}…`
      await $fetch<Record<string, unknown>>('/api/v1/media/video', {
        method: 'POST',
        body: { uid, size: file.size },
      })
      return true
    }
    catch (err: unknown) {
      if (createdId) {
        await cleanupFailedUpload(createdId)
      }
      if ((err as { aborted?: boolean })?.aborted || cancelRequested) {
        toast.add({ title: 'Upload cancelled', description: file.name, color: 'neutral' })
        return false
      }
      console.error('Video upload failed:', err)
      const status = (err as { status?: number })?.status
      const errorMsg = getErrorMessage(err, 'Verify your Cloudflare Stream settings.')
      if (status === 402 || status === 403) {
        streamError.value = errorMsg
        cancelRequested = true
      }
      else {
        toast.add({ title: `Upload failed: ${file.name}`, color: 'error', description: errorMsg })
      }
      return false
    }
    finally {
      activeController = null
    }
  }

  async function uploadMany(files: File[]) {
    if (!files.length || uploading.value) return
    uploading.value = true
    streamError.value = null
    cancelRequested = false
    let succeeded = 0

    try {
      for (let i = 0; i < files.length; i++) {
        if (cancelRequested) break
        const ok = await uploadOne(files[i]!, i, files.length)
        if (ok) succeeded++
      }
      if (succeeded > 0) {
        toast.add({
          title: succeeded === 1 ? 'Video uploaded!' : `${succeeded} videos uploaded!`,
          color: 'success',
          description: 'Cloudflare Stream is now processing.',
        })
      }
      await onUploaded?.()
    }
    finally {
      uploading.value = false
      queueInfo.value = null
      activeController = null
    }
  }

  async function upload(file: File) {
    await uploadMany([file])
  }

  return { uploading, progress, statusText, streamError, queueInfo, upload, uploadMany, cancel }
}

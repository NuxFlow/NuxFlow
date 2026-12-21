import type { BulkAltTextResult, MediaItem } from '#shared/lib/media-types'

// The alt-text endpoint handles a small batch per request, inline (see bulk-alt-text.post.ts
// for why it no longer runs in the background), so this calls it in a loop while it reports
// more images waiting. Bounded so a server-side bug that always reports `hasMore` can't spin
// into an unbounded loop of AI-provider calls.
const BULK_ALT_MAX_BATCHES = 200 // x 5 images = up to 1000 images per click
const BULK_VARIANTS_MAX_BATCHES = 100

interface MissingVariantsResponse {
  total: number
  hasMore: boolean
  items: Array<{ id: string; url: string; originalName: string; mimeType: string; width: number | null; height: number | null }>
}

interface MediaBulkToolsOptions {
  action: ReturnType<typeof useAdminAction>
  /** The files on screen, updated in place as alt text arrives. */
  files: Ref<MediaItem[]>
  refresh: () => Promise<void>
  refreshMedia: () => Promise<void>
}

/** The media library's whole-library buttons: Generate sizes and Auto alt text. */
export function useMediaBulkTools(opts: MediaBulkToolsOptions) {
  const { run, isRunning, toast } = opts.action

  const bulkAltLoading = computed(() => isRunning('bulkAlt'))
  const bulkAltProgress = ref({ done: 0, failed: 0 })
  let bulkAltCancelled = false

  // Backfills pre-generated WebP sizes (400w/960w/1600w) for existing or server-imported
  // R2 images in the browser — zero Worker CPU/RAM and zero Cloudflare Image Transformations.
  const bulkVariantsLoading = computed(() => isRunning('bulkVariants'))
  const bulkVariantsProgress = ref({ done: 0, skipped: 0, failed: 0, total: 0 })
  let bulkVariantsCancelled = false

  onBeforeUnmount(() => {
    bulkAltCancelled = true
    bulkVariantsCancelled = true
  })

  /** Makes and uploads one image's sizes; true when it needed any. */
  async function sizeOneImage(item: MissingVariantsResponse['items'][number]): Promise<boolean> {
    const imgRes = await fetch(item.url)
    if (!imgRes.ok) throw new Error(`HTTP ${imgRes.status}`)
    const blob = await imgRes.blob()
    const generated = await generateImageVariants(blob, item.originalName)
    const fd = new FormData()
    if (generated?.width) fd.append('width', String(generated.width))
    if (generated?.height) fd.append('height', String(generated.height))
    const made = Boolean(generated && generated.variants.length > 0)
    if (made) {
      for (const v of generated!.variants) fd.append(`variant_${v.width}`, v.file)
    }
    else {
      fd.append('none', '1')
    }
    await $fetch(`/api/v1/media/${item.id}/variants`, { method: 'POST', body: fd })
    return made
  }

  // A second press while it runs pauses it.
  async function runBulkImageVariants() {
    if (bulkVariantsLoading.value) {
      bulkVariantsCancelled = true
      return
    }
    bulkVariantsCancelled = false
    bulkVariantsProgress.value = { done: 0, skipped: 0, failed: 0, total: 0 }
    const skipIds: string[] = []

    const finished = await run(async () => {
      for (let batch = 0; batch < BULK_VARIANTS_MAX_BATCHES && !bulkVariantsCancelled; batch++) {
        const res = await $fetch<MissingVariantsResponse>('/api/v1/media/variants/missing', {
          query: { limit: '20', ...(skipIds.length ? { skipIds: skipIds.join(',') } : {}) },
        })
        if (batch === 0) bulkVariantsProgress.value.total = res.total
        if (!res.items.length) break

        for (const item of res.items) {
          if (bulkVariantsCancelled) break
          try {
            if (await sizeOneImage(item)) bulkVariantsProgress.value.done++
            else bulkVariantsProgress.value.skipped++
          }
          catch {
            bulkVariantsProgress.value.failed++
            skipIds.push(item.id)
          }
        }
        if (!res.hasMore) break
      }
      await opts.refreshMedia()
      return true
    }, { errorTitle: 'Failed to generate image sizes', key: 'bulkVariants' })

    if (!finished) return
    const { done, skipped, failed } = bulkVariantsProgress.value
    if (done === 0 && skipped === 0 && failed === 0) {
      toast.add({ title: 'All images already have responsive sizes', color: 'info' })
      return
    }
    const parts = [
      done ? `${done} resized` : '',
      skipped ? `${skipped} already small` : '',
      failed ? `${failed} failed` : '',
    ].filter(Boolean)
    toast.add({
      title: bulkVariantsCancelled ? 'Image sizing paused' : 'Image sizes generated',
      description: parts.join(', '),
      color: failed ? 'warning' : 'success',
    })
  }

  // Images that fail are sent back as `skipIds` so they aren't retried on every batch.
  async function runBulkAltText() {
    bulkAltCancelled = false
    bulkAltProgress.value = { done: 0, failed: 0 }
    const skipIds: string[] = []
    const finished = await run(async () => {
      for (let batch = 0; batch < BULK_ALT_MAX_BATCHES && !bulkAltCancelled; batch++) {
        const res = await $fetch<BulkAltTextResult>('/api/v1/ai/bulk-alt-text', {
          method: 'POST',
          body: { skipIds },
        })
        skipIds.push(...res.failed)
        bulkAltProgress.value = { done: bulkAltProgress.value.done + res.processed, failed: bulkAltProgress.value.failed + res.skipped }
        for (const { id, altText } of res.updated) {
          const file = opts.files.value.find(f => f.id === id)
          if (file) file.altText = altText
        }
        if (!res.hasMore) break
      }
      return true
    }, { errorTitle: "Couldn't generate alt text", key: 'bulkAlt' })
    await opts.refresh()
    if (!finished) return
    const { done, failed } = bulkAltProgress.value
    if (!done && !failed) {
      toast.add({ title: 'Every image already has alt text', color: 'info' })
      return
    }
    toast.add({
      title: `Alt text generated for ${done} image${done !== 1 ? 's' : ''}`,
      description: failed ? `${failed} image${failed !== 1 ? 's' : ''} couldn't be processed — check the AI provider settings, or try those again later.` : undefined,
      color: failed ? 'warning' : 'success',
    })
  }

  /** The Generate sizes button's text while it runs. */
  const bulkVariantsLabel = computed(() => {
    if (!bulkVariantsLoading.value) return 'Generate sizes'
    const p = bulkVariantsProgress.value
    return `Sizing… ${p.done + p.skipped + p.failed}${p.total ? ` / ${p.total}` : ''}`
  })
  const bulkAltLabel = computed(() => bulkAltLoading.value
    ? `Alt text… ${bulkAltProgress.value.done + bulkAltProgress.value.failed} done`
    : 'Auto alt text')

  return { bulkAltLoading, bulkVariantsLoading, bulkVariantsLabel, bulkAltLabel, runBulkImageVariants, runBulkAltText }
}

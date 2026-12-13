<script setup lang="ts">
import { mediaThumbUrl, type BulkAltTextResult, type MediaFolder, type MediaFoldersResponse, type MediaItem } from '#shared/lib/media-types'
import type { MediaDetailForm } from '~/types/admin-forms'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Media' })

// ── Data ──────────────────────────────────────────────────────────────────────
const selectedFolderId = ref<string | null | undefined>(undefined) // undefined = all

const { data: folderData, refresh: refreshFolders } = await useFetch<MediaFoldersResponse>('/api/v1/media/folders')
const folders = computed<MediaFolder[]>(() => folderData.value?.folders ?? [])
const unfolderedCount = computed(() => folderData.value?.unfolderedCount ?? 0)
// Every file on the site: outside folders plus each folder's (not just the ones loaded so far).
const allFilesCount = computed(() => unfolderedCount.value + folders.value.reduce((n, f) => n + (f.fileCount ?? 0), 0))

const MEDIA_PAGE_SIZE = 60
const mediaPage = ref(1)
const viewMode = ref<'grid' | 'list'>('grid')
onMounted(() => {
  const saved = window.localStorage.getItem('nuxflow.media.viewMode')
  if (saved === 'list' || saved === 'grid') viewMode.value = saved
})
watch(viewMode, (v) => {
  if (import.meta.client) window.localStorage.setItem('nuxflow.media.viewMode', v)
})

// Find (file name, alt text, caption), kind of file and order (GET /api/v1/media).
const search = ref('')
const searchTerm = ref('')
let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(search, (v) => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { searchTerm.value = v.trim() }, 300)
})
const kind = ref<'all' | 'image' | 'video' | 'audio' | 'document'>('all')
const kindOptions = [
  { label: 'All files', value: 'all' },
  { label: 'Images', value: 'image' },
  { label: 'Videos', value: 'video' },
  { label: 'Audio', value: 'audio' },
  { label: 'Documents', value: 'document' },
]
const sort = ref<'newest' | 'oldest' | 'name' | 'largest'>('newest')
const sortOptions = [
  { label: 'Newest first', value: 'newest' },
  { label: 'Oldest first', value: 'oldest' },
  { label: 'Name A–Z', value: 'name' },
  { label: 'Largest first', value: 'largest' },
]

watch([selectedFolderId, searchTerm, kind, sort], () => {
  mediaPage.value = 1
})

function folderQuery(): Record<string, string> {
  const q: Record<string, string> = { limit: String(MEDIA_PAGE_SIZE), page: String(mediaPage.value), sort: sort.value }
  if (selectedFolderId.value !== undefined) q.folderId = selectedFolderId.value === null ? 'null' : selectedFolderId.value
  if (searchTerm.value) q.q = searchTerm.value
  if (kind.value !== 'all') q.kind = kind.value
  return q
}

const { data, error: mediaError, refresh: refreshMedia } = await useFetch<{ files: MediaItem[]; page: number; limit: number; total: number }>('/api/v1/media', {
  query: computed(() => folderQuery()),
  watch: [selectedFolderId, searchTerm, kind, sort, mediaPage],
})

const files = computed<MediaItem[]>(() => data.value?.files ?? [])
const totalFiles = computed(() => data.value?.total ?? files.value.length)
const pageRangeText = computed(() => {
  if (!totalFiles.value) return ''
  const start = (mediaPage.value - 1) * MEDIA_PAGE_SIZE + 1
  const end = Math.min(totalFiles.value, start + files.value.length - 1)
  return `${start}–${end} of ${totalFiles.value}`
})

async function refresh() {
  await Promise.all([refreshFolders(), refreshMedia()])
}

// Viewers browse; authors upload and describe files; editors also delete and organise
// (the server checks the same: media/upload, media/[id].delete, media/folders).
const { can } = useSiteRole()

// ── Upload ────────────────────────────────────────────────────────────────────
// One instance for the whole page; each action has its own key for its spinner.
const { run, isRunning, toast } = useAdminAction()
const uploading = computed(() => isRunning('upload'))
const fileInput = ref<HTMLInputElement>()

// ── AI image generation ───────────────────────────────────────────────────────
const showAiImageModal = ref(false)

function onAiImageGenerated(url: string) {
  showAiImageModal.value = false
  refresh()
  toast.add({ title: 'Image saved to media library', color: 'success', description: url.slice(0, 60) })
}

// ── Bulk alt text ─────────────────────────────────────────────────────────────
// The endpoint handles a small batch per request, inline (see bulk-alt-text.post.ts for why
// it no longer runs in the background), so this just calls it in a loop while it reports
// more images waiting, updating the library as each batch lands. Images that fail are sent
// back as `skipIds` so they aren't retried on every batch. Bounded by BULK_ALT_MAX_BATCHES
// so a server-side bug that always reports `hasMore` can't spin into an unbounded loop of
// AI-provider calls.
const BULK_ALT_MAX_BATCHES = 200 // x 5 images = up to 1000 images per click
const bulkAltLoading = computed(() => isRunning('bulkAlt'))
const bulkAltProgress = ref({ done: 0, failed: 0 })
let bulkAltCancelled = false

// ── Bulk responsive variants ("Generate image sizes") ─────────────────────────
// Backfills pre-generated WebP sizes (400w/960w/1600w) for existing or server-imported
// R2 images in the browser — zero Worker CPU/RAM and zero Cloudflare Image Transformations.
interface MissingVariantsResponse {
  total: number
  hasMore: boolean
  items: Array<{ id: string; url: string; originalName: string; mimeType: string; width: number | null; height: number | null }>
}
const bulkVariantsLoading = computed(() => isRunning('bulkVariants'))
const bulkVariantsProgress = ref({ done: 0, skipped: 0, failed: 0, total: 0 })
let bulkVariantsCancelled = false

onBeforeUnmount(() => {
  bulkAltCancelled = true
  bulkVariantsCancelled = true
})

async function runBulkImageVariants() {
  if (bulkVariantsLoading.value) {
    bulkVariantsCancelled = true
    return
  }
  bulkVariantsCancelled = false
  bulkVariantsProgress.value = { done: 0, skipped: 0, failed: 0, total: 0 }
  const skipIds: string[] = []

  const finished = await run(async () => {
    for (let batch = 0; batch < 100 && !bulkVariantsCancelled; batch++) {
      const res = await $fetch<MissingVariantsResponse>('/api/v1/media/variants/missing', {
        query: { limit: '20', ...(skipIds.length ? { skipIds: skipIds.join(',') } : {}) },
      })
      if (batch === 0) bulkVariantsProgress.value.total = res.total
      if (!res.items.length) break

      for (const item of res.items) {
        if (bulkVariantsCancelled) break
        try {
          const imgRes = await fetch(item.url)
          if (!imgRes.ok) throw new Error(`HTTP ${imgRes.status}`)
          const blob = await imgRes.blob()
          const generated = await generateImageVariants(blob, item.originalName)
          const fd = new FormData()
          if (generated?.width) fd.append('width', String(generated.width))
          if (generated?.height) fd.append('height', String(generated.height))
          if (generated && generated.variants.length > 0) {
            for (const v of generated.variants) fd.append(`variant_${v.width}`, v.file)
          } else {
            fd.append('none', '1')
          }
          await $fetch(`/api/v1/media/${item.id}/variants`, { method: 'POST', body: fd })
          if (generated && generated.variants.length > 0) bulkVariantsProgress.value.done++
          else bulkVariantsProgress.value.skipped++
        } catch {
          bulkVariantsProgress.value.failed++
          skipIds.push(item.id)
        }
      }
      if (!res.hasMore) break
    }
    await refreshMedia()
    return true
  }, { errorTitle: 'Failed to generate image sizes', key: 'bulkVariants' })

  if (finished) {
    const { done, skipped, failed } = bulkVariantsProgress.value
    if (done === 0 && skipped === 0 && failed === 0) {
      toast.add({ title: 'All images already have responsive sizes', color: 'info' })
    } else {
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
  }
}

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
        const file = files.value.find(f => f.id === id)
        if (file) file.altText = altText
      }
      if (!res.hasMore) break
    }
    return true
  }, { errorTitle: "Couldn't generate alt text", key: 'bulkAlt' })
  await refresh()
  if (finished) {
    const { done, failed } = bulkAltProgress.value
    if (!done && !failed) {
      toast.add({ title: 'Every image already has alt text', color: 'info' })
    }
    else {
      toast.add({
        title: `Alt text generated for ${done} image${done !== 1 ? 's' : ''}`,
        description: failed ? `${failed} image${failed !== 1 ? 's' : ''} couldn't be processed — check the AI provider settings, or try those again later.` : undefined,
        color: failed ? 'warning' : 'success',
      })
    }
  }
}

// One file failing (too big, storage full) no longer stops the rest: each is tried, and the
// ones that didn't go are named. Files over the 20 MB limit are refused before uploading.
const MAX_UPLOAD_MB = 20
// Each file in the upload under way, with how far it has gone (QA GAP-012: a big file showed
// only a spinner on the button). Cleared when the next upload starts.
interface UploadRow { key: string; name: string; size: number; state: 'waiting' | 'sending' | 'processing' | 'done' | 'failed'; fraction: number; error?: string }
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
        if (selectedFolderId.value !== undefined && selectedFolderId.value !== null) {
          const url: string = `/api/v1/media/${result.id}`
          await $fetch<Record<string, unknown>>(url, { method: 'PATCH', body: { folderId: selectedFolderId.value } })
        }
        done++
        setRow(key, { state: 'done', fraction: 1 })
      }
      catch (err) {
        failed.push(`${file.name} (${getErrorMessage(err, 'failed')})`)
        setRow(key, { state: 'failed', error: getErrorMessage(err, 'Failed') })
      }
    }
    await refresh()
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

// ── Folders ───────────────────────────────────────────────────────────────────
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
    await refreshFolders()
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
const TOP_FOLDER = '__top__'
const editingFolder = ref<{ id: string; name: string; parentId: string } | null>(null)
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
    await refreshFolders()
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
    await refresh()
  }, { errorTitle: "Couldn't delete folder", key: `deleteFolder:${id}` })
}

// ── Detail panel ──────────────────────────────────────────────────────────────
const showDetail = ref(false)
const detail = ref<MediaItem | null>(null)
const detailForm = ref<MediaDetailForm>({ originalName: '', altText: '', caption: '', folderId: null, focalX: null, focalY: null })
const savingDetail = computed(() => isRunning('saveDetail'))
const deletingDetail = computed(() => isRunning('deleteFile'))
const replacingDetail = computed(() => isRunning('replaceFile'))
const detailAiLoading = computed(() => isRunning('detailAlt'))
const detailLoading = ref(false)

async function generateDetailAltText() {
  if (!detail.value) return
  const mediaId = detail.value.id
  const res = await run(() => $fetch<{ altText: string }>('/api/v1/ai/alt-text', {
    method: 'POST',
    body: { mediaId },
  }), { errorTitle: "Couldn't generate alt text", key: 'detailAlt' })
  if (res) detailForm.value = { ...detailForm.value, altText: res.altText }
}

async function openDetail(file: MediaItem) {
  detail.value = file
  detailForm.value = {
    originalName: file.originalName ?? '',
    altText: file.altText ?? '',
    caption: file.caption ?? '',
    folderId: file.folderId ?? null,
    focalX: file.focalX ?? null,
    focalY: file.focalY ?? null,
  }
  showDetail.value = true

  // The list projection (`GET /api/v1/media`) deliberately excludes `metadata` (EXIF) to
  // keep the grid payload small — fetch the full row here so the detail modal can show it.
  detailLoading.value = true
  try {
    const full = await $fetch<MediaItem>(`/api/v1/media/${file.id}`)
    // Guard against the user opening a different file before this resolves.
    if (detail.value?.id === file.id) {
      detail.value = full
    }
  } catch {
    // Keep the list-projection fallback already applied above — worst case, EXIF
    // just doesn't show for this file.
  } finally {
    detailLoading.value = false
  }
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
    await refresh()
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
    await refresh()
    const fullUrl: string = `/api/v1/media/${target.id}`
    const full = await $fetch<MediaItem>(fullUrl)
    detail.value = full
    detailForm.value = {
      ...detailForm.value,
      originalName: full.originalName,
    }
  }, { successTitle: 'File replaced', errorTitle: "Couldn't replace file", key: 'replaceFile' })
}

async function deleteFile() {
  if (!detail.value) return
  const target = detail.value
  // The full row (opened in the panel) says where the file is used; deleting it breaks those.
  const usage = target.usage
  const used = Boolean(usage && (usage.items.length || usage.settings.length))
  const where = used
    ? [
        ...(usage!.items.length ? [`${usage!.items.length} page${usage!.items.length === 1 ? '' : 's'} (${usage!.items.slice(0, 3).map(i => `"${i.title}"`).join(', ')}${usage!.items.length > 3 ? '…' : ''})`] : []),
        ...(usage!.settings.length ? ['your site settings (such as the logo or share image)'] : []),
      ].join(' and ')
    : ''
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
    await refresh()
  }, { errorTitle: "Couldn't delete file", key: 'deleteFile' })
}

// ── Selection and bulk actions (editor+, like moving and deleting one file) ────────
const selectedIds = ref(new Set<string>())
watch(data, () => { selectedIds.value = new Set() })
function toggleFile(id: string) {
  const next = new Set(selectedIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  selectedIds.value = next
}
const bulkFolder = ref<string | null>(null)

async function moveFilesToFolder(ids: string[], folderId: string | null) {
  if (!ids.length) return
  await run(async () => {
    for (const id of ids) {
      const url: string = `/api/v1/media/${id}`
      await $fetch<Record<string, unknown>>(url, { method: 'PATCH', body: { folderId } })
    }
    selectedIds.value = new Set()
    await refresh()
    return ids.length
  }, { key: 'bulk', successTitle: n => `Moved ${n} file${n === 1 ? '' : 's'}`, errorTitle: "Couldn't move every file" })
}

async function bulkMove() {
  await moveFilesToFolder([...selectedIds.value], bulkFolder.value)
}

function onMediaDragStart(e: DragEvent, file: MediaItem) {
  if (!can('editor') || !e.dataTransfer) return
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
    await refresh()
    return { deleted, inUse }
  }, {
    key: 'bulk',
    successTitle: r => `Deleted ${r.deleted} file${r.deleted === 1 ? '' : 's'}${r.inUse ? ` — ${r.inUse} still in use, kept` : ''}`,
    errorTitle: "Couldn't delete every file",
  })
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function isImage(mime: string) { return mime.startsWith('image/') }

const folderOptions = computed(() => [
  { label: 'No folder', value: null },
  ...folderTree(folders.value).map(r => ({ label: r.path, value: r.folder.id })),
])

// Copied as a full address (a site-relative /_nuxflow/media/… link is no use pasted into an
// email or another site). Not useAdminAction(): no request, just the clipboard.
async function copyUrl(url: string) {
  const full = /^https?:\/\//.test(url) ? url : new URL(url, window.location.origin).href
  try {
    await window.navigator.clipboard.writeText(full)
    toast.add({ title: 'Link copied', description: full, color: 'success' })
  } catch {
    toast.add({ title: "Couldn't copy the link", description: full, color: 'error' })
  }
}
</script>

<template>
  <div class="space-y-4">
    <AdminMediaStorageWarning />

    <UAlert v-if="mediaError" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(mediaError, 'Could not load the media library')" />

    <div class="flex flex-wrap items-center justify-between gap-2">
      <h1 class="text-xl font-bold text-gray-900 dark:text-white">Media library</h1>
      <div class="flex flex-wrap items-center gap-2">
        <UButton
          v-if="can('author')"
          icon="i-lucide-image-plus"
          variant="outline"
          size="sm"
          title="Generate an image with AI"
          @click="showAiImageModal = true"
        >
          AI Image
        </UButton>
        <UButton
          v-if="can('editor')"
          icon="i-lucide-scaling"
          variant="outline"
          size="sm"
          :loading="bulkVariantsLoading"
          title="Generate responsive WebP thumbnails and sizes for older or imported images"
          @click="runBulkImageVariants"
        >
          {{ bulkVariantsLoading ? `Sizing… ${bulkVariantsProgress.done + bulkVariantsProgress.skipped + bulkVariantsProgress.failed}${bulkVariantsProgress.total ? ` / ${bulkVariantsProgress.total}` : ''}` : 'Generate sizes' }}
        </UButton>
        <UButton
          v-if="can('editor')"
          icon="i-lucide-sparkles"
          variant="outline"
          size="sm"
          :loading="bulkAltLoading"
          title="Generate alt text for all images missing it"
          @click="runBulkAltText"
        >
          {{ bulkAltLoading ? `Alt text… ${bulkAltProgress.done + bulkAltProgress.failed} done` : 'Auto alt text' }}
        </UButton>
        <UButton v-if="can('author')" icon="i-lucide-upload" :loading="uploading" @click="fileInput?.click()">
          Upload
        </UButton>
      </div>
      <input ref="fileInput" type="file" multiple class="sr-only" @change="handleUpload">
    </div>

    <div class="flex flex-col md:flex-row gap-4 md:items-start">
      <AdminMediaFolderSidebar
        ref="folderSidebar"
        :folders="folders"
        :unfoldered-count="unfolderedCount"
        :total-files-count="allFilesCount"
        :selected-folder-id="selectedFolderId"
        :creating-folder="creatingFolder"
        :new-folder-name="newFolderName"
        :can-manage="can('editor')"
        @select="(id: string | null | undefined) => (selectedFolderId = id)"
        @update:new-folder-name="(v: string) => (newFolderName = v)"
        @start-create="startCreatingFolder"
        @submit-create="createFolder"
        @cancel-create="cancelCreatingFolder"
        @delete="deleteFolder"
        @edit="startEditFolder"
        @drop-files="moveFilesToFolder"
      />

      <!-- Main content -->
      <div class="flex-1 min-w-0 space-y-4">
        <!-- Drop zone -->
        <div
          v-if="can('author')"
          class="border-2 border-dashed border-gray-200 dark:border-gray-700 rounded-xl p-6 text-center transition-colors hover:border-primary-400 cursor-pointer"
          @dragover.prevent
          @drop="onDrop"
          @click="fileInput?.click()"
        >
          <UIcon name="i-lucide-upload-cloud" class="w-7 h-7 text-gray-300 mx-auto mb-1" />
          <p class="text-sm text-gray-400">Drop files here or <span class="text-primary-500">browse</span></p>
          <p class="text-xs text-gray-300 mt-0.5">Max 20 MB per file</p>
        </div>

        <!-- The upload under way (or just finished), a bar per file -->
        <div v-if="uploadRows.length" class="rounded-xl border border-gray-200 dark:border-gray-800 p-3 space-y-2" data-testid="upload-progress" aria-live="polite">
          <div class="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
            <span>{{ uploading ? 'Uploading…' : 'Finished' }} {{ uploadSummary.finished }} of {{ uploadSummary.total }} done</span>
            <UButton v-if="!uploading" size="xs" variant="ghost" color="neutral" label="Hide" @click="uploadRows = []" />
          </div>
          <ul class="space-y-1.5 max-h-48 overflow-y-auto">
            <li v-for="row in uploadRows" :key="row.key" class="text-xs">
              <div class="flex items-center justify-between gap-2">
                <span class="truncate" :title="row.name">{{ row.name }}</span>
                <span class="shrink-0 tabular-nums" :class="row.state === 'failed' ? 'text-red-500' : 'text-gray-500 dark:text-gray-400'">
                  {{ row.state === 'waiting' ? 'Waiting' : row.state === 'sending' ? `${Math.round(row.fraction * 100)}% of ${formatBytes(row.size)}` : row.state === 'processing' ? 'Saving…' : row.state === 'done' ? 'Done' : row.error }}
                </span>
              </div>
              <UProgress v-if="row.state === 'sending' || row.state === 'processing'" :model-value="row.state === 'processing' ? null : Math.round(row.fraction * 100)" size="xs" class="mt-1" />
            </li>
          </ul>
        </div>

        <div class="flex flex-wrap items-center gap-2">
          <UInput v-model="search" icon="i-lucide-search" placeholder="Find by name, alt text or caption…" size="sm" class="w-64" aria-label="Find files" />
          <USelect v-model="kind" :items="kindOptions" size="sm" class="w-36" aria-label="Kind of file" />
          <USelect v-model="sort" :items="sortOptions" size="sm" class="w-40" aria-label="Sort" />
          <div class="ml-auto flex items-center gap-2">
            <span v-if="pageRangeText" class="text-xs text-gray-500 tabular-nums">{{ pageRangeText }}</span>
            <div class="inline-flex rounded-lg border border-gray-200 dark:border-gray-700 p-0.5" role="group" aria-label="Library view">
              <UButton
                size="xs"
                :variant="viewMode === 'grid' ? 'soft' : 'ghost'"
                :color="viewMode === 'grid' ? 'primary' : 'neutral'"
                icon="i-lucide-layout-grid"
                aria-label="Grid view"
                :aria-pressed="viewMode === 'grid'"
                @click="viewMode = 'grid'"
              />
              <UButton
                size="xs"
                :variant="viewMode === 'list' ? 'soft' : 'ghost'"
                :color="viewMode === 'list' ? 'primary' : 'neutral'"
                icon="i-lucide-list"
                aria-label="List view"
                :aria-pressed="viewMode === 'list'"
                @click="viewMode = 'list'"
              />
            </div>
          </div>
        </div>

        <!-- Floats over the page instead of pushing the files down (QA GAP-012). -->
        <div v-if="selectedIds.size" class="fixed bottom-4 inset-x-4 sm:inset-x-auto sm:left-1/2 sm:-translate-x-1/2 z-40 flex flex-wrap items-center gap-2 rounded-lg border border-primary-200 dark:border-primary-900 bg-white dark:bg-gray-900 shadow-lg px-3 py-2" data-testid="media-bulk-bar">
          <span class="text-sm font-medium text-gray-900 dark:text-white">{{ selectedIds.size }} selected</span>
          <USelect v-model="bulkFolder" :items="folderOptions" size="xs" class="w-40" aria-label="Move to folder" />
          <UButton size="xs" variant="soft" icon="i-lucide-folder-input" :loading="isRunning('bulk')" @click="bulkMove">Move</UButton>
          <UButton size="xs" variant="soft" color="error" icon="i-lucide-trash-2" :loading="isRunning('bulk')" @click="bulkDelete">Delete</UButton>
          <UButton size="xs" variant="ghost" color="neutral" class="ml-auto" @click="selectedIds = new Set()">Clear</UButton>
        </div>

        <!-- Grid -->
        <div v-if="files.length && viewMode === 'grid'" class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3">
          <div
            v-for="file in files"
            :key="file.id"
            :draggable="can('editor')"
            class="group relative aspect-square rounded-lg overflow-hidden bg-gray-100 dark:bg-gray-800 border cursor-pointer"
            :class="selectedIds.has(file.id) ? 'border-primary-500 ring-2 ring-primary-500' : 'border-gray-200 dark:border-gray-700'"
            @click="openDetail(file)"
            @dragstart="onMediaDragStart($event, file)"
          >
            <label
              v-if="can('editor')"
              class="absolute top-1.5 left-1.5 z-10 rounded bg-white/90 dark:bg-gray-900/90 p-1 leading-none"
              :class="selectedIds.size ? '' : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100'"
              @click.stop
            >
              <input type="checkbox" class="rounded" :checked="selectedIds.has(file.id)" :aria-label="`Select ${file.originalName}`" @change="toggleFile(file.id)">
            </label>
            <img
              v-if="isImage(file.mimeType)"
              :src="mediaThumbUrl(file)"
              :alt="file.altText || file.originalName"
              loading="lazy"
              class="w-full h-full object-cover"
            >
            <div v-else class="w-full h-full flex flex-col items-center justify-center gap-1 p-2">
              <UIcon name="i-lucide-file" class="w-8 h-8 text-gray-400" />
              <span class="text-xs text-gray-400 text-center truncate w-full">{{ file.originalName }}</span>
            </div>
            <div class="absolute inset-0 bg-black/50 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity flex flex-col items-center justify-center gap-2 p-2">
              <span class="text-white text-xs text-center line-clamp-2 leading-tight">{{ file.originalName }}</span>
              <div class="flex gap-1">
                <UButton
                  size="xs"
                  variant="solid"
                  color="neutral"
                  icon="i-lucide-copy"
                  :aria-label="`Copy the link to ${file.originalName}`"
                  title="Copy link"
                  @click.stop="copyUrl(file.url)"
                />
              </div>
            </div>
          </div>
        </div>

        <!-- List -->
        <div v-else-if="files.length && viewMode === 'list'" class="rounded-xl border border-gray-200 dark:border-gray-800 bg-white dark:bg-gray-900 overflow-x-auto">
          <table class="w-full text-sm">
            <thead>
              <tr class="border-b border-gray-100 dark:border-gray-800 text-left text-xs text-gray-500">
                <th v-if="can('editor')" class="w-8 py-2.5 pl-3" />
                <th class="py-2.5 px-3 font-medium">File</th>
                <th class="py-2.5 px-3 font-medium">Type</th>
                <th class="py-2.5 px-3 font-medium">Dimensions</th>
                <th class="py-2.5 px-3 font-medium">Size</th>
                <th class="py-2.5 px-3 font-medium">Added</th>
                <th class="py-2.5 pr-3 text-right font-medium">Actions</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-100 dark:divide-gray-800">
              <tr
                v-for="file in files"
                :key="file.id"
                :draggable="can('editor')"
                class="cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors"
                :class="selectedIds.has(file.id) ? 'bg-primary-50/40 dark:bg-primary-950/20' : ''"
                @click="openDetail(file)"
                @dragstart="onMediaDragStart($event, file)"
              >
                <td v-if="can('editor')" class="py-2 pl-3" @click.stop>
                  <input type="checkbox" class="rounded" :checked="selectedIds.has(file.id)" :aria-label="`Select ${file.originalName}`" @change="toggleFile(file.id)">
                </td>
                <td class="py-2 px-3">
                  <div class="flex items-center gap-3 min-w-0">
                    <div class="w-9 h-9 rounded bg-gray-100 dark:bg-gray-800 overflow-hidden shrink-0 flex items-center justify-center">
                      <img v-if="isImage(file.mimeType)" :src="mediaThumbUrl(file)" :alt="file.altText || file.originalName" loading="lazy" class="w-full h-full object-cover">
                      <UIcon v-else name="i-lucide-file" class="w-4 h-4 text-gray-400" />
                    </div>
                    <div class="min-w-0">
                      <p class="font-medium text-gray-900 dark:text-white truncate max-w-xs">{{ file.originalName }}</p>
                      <p v-if="file.altText" class="text-xs text-gray-400 truncate max-w-xs">{{ file.altText }}</p>
                    </div>
                  </div>
                </td>
                <td class="py-2 px-3 text-xs text-gray-500 whitespace-nowrap">{{ file.mimeType }}</td>
                <td class="py-2 px-3 text-xs text-gray-500 tabular-nums whitespace-nowrap">{{ file.width && file.height ? `${file.width} × ${file.height}` : '—' }}</td>
                <td class="py-2 px-3 text-xs text-gray-500 tabular-nums whitespace-nowrap">{{ formatBytes(file.size) }}</td>
                <td class="py-2 px-3 text-xs text-gray-400 whitespace-nowrap">{{ formatLocalDate(file.createdAt) }}</td>
                <td class="py-2 pr-3 text-right whitespace-nowrap" @click.stop>
                  <UButton
                    size="xs"
                    variant="ghost"
                    color="neutral"
                    icon="i-lucide-copy"
                    :aria-label="`Copy the link to ${file.originalName}`"
                    title="Copy link"
                    @click="copyUrl(file.url)"
                  />
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div v-if="totalFiles > MEDIA_PAGE_SIZE" class="flex justify-center pt-2">
          <UPagination v-model:page="mediaPage" :total="totalFiles" :items-per-page="MEDIA_PAGE_SIZE" />
        </div>

        <div v-else-if="!files.length && !mediaError" class="text-center py-12 text-gray-400">
          <UIcon name="i-lucide-image" class="w-10 h-10 mx-auto mb-2 opacity-50" />
          <p class="text-sm">{{ searchTerm || kind !== 'all' ? 'Nothing matches' : selectedFolderId !== undefined ? 'No files in this folder' : 'No media uploaded yet' }}</p>
        </div>
      </div>
    </div>

    <AdminMediaDetailPanel
      v-model:open="showDetail"
      v-model:form="detailForm"
      :file="detail"
      :folder-options="folderOptions"
      :loading="detailLoading"
      :saving="savingDetail"
      :deleting="deletingDetail"
      :replacing="replacingDetail"
      :can-delete="can('editor')"
      :can-edit="can('author')"
      :ai-loading="detailAiLoading"
      @save="saveDetail"
      @delete="deleteFile"
      @replace="replaceDetailFile"
      @generate-alt-text="generateDetailAltText"
    />

    <!-- AI image generation modal -->
    <UModal v-model:open="showAiImageModal" title="Generate image with AI">
      <template #body>
        <MediaAiGenerateImageModal
          @generated="(url: string, mediaId?: string) => onAiImageGenerated(url)"
          @close="showAiImageModal = false"
        />
      </template>
    </UModal>

    <UModal :open="!!editingFolder" title="Rename or move folder" @update:open="(v: boolean) => { if (!v) editingFolder = null }">
      <template #body>
        <form v-if="editingFolder" class="space-y-4" @submit.prevent="saveFolder">
          <UFormField label="Name">
            <UInput v-model="editingFolder.name" class="w-full" maxlength="100" autofocus />
          </UFormField>
          <UFormField label="Inside">
            <USelect v-model="editingFolder.parentId" :items="editParentOptions" class="w-full" />
          </UFormField>
          <div class="flex justify-end gap-2">
            <UButton variant="ghost" color="neutral" @click="editingFolder = null">Cancel</UButton>
            <UButton type="submit" :loading="isRunning('saveFolder')" :disabled="!editingFolder.name.trim()">Save</UButton>
          </div>
        </form>
      </template>
    </UModal>
  </div>
</template>

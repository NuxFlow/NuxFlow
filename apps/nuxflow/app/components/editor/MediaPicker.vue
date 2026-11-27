<script setup lang="ts">
import { mediaThumbUrl, type MediaFoldersResponse, type MediaItem, type VideoAsset } from '#shared/lib/media-types'
// Media library picker. Single-select by default (featured images, SEO images, the
// Image block); `multiple` is used by Gallery/Carousel image lists, where a
// photographer adds a whole shoot at once — so it can filter by folder, sort by file
// name (camera order), select everything shown, and keep loading past one page.
// `kind` keeps image fields from picking a PDF or an MP3 (it went in as a broken <img>);
// 'any' shows everything.
const props = withDefaults(defineProps<{ multiple?: boolean; kind?: 'image' | 'video' | 'audio' | 'document' | 'any' }>(), { multiple: false, kind: 'image' })

interface PickedFile { url: string; altText?: string; caption?: string; width?: number | null; height?: number | null; focalX?: number | null; focalY?: number | null }

const emit = defineEmits<{
  select: [PickedFile]
  selectMany: [PickedFile[]]
}>()

const PAGE_SIZE = 200

const folderId = ref<string>('all')
const sort = ref<'newest' | 'name'>(props.multiple ? 'name' : 'newest')
const files = ref<MediaItem[]>([])
const total = ref(0)
const page = ref(0)
const loading = ref(false)
const loadError = ref('')

const { data: folderData } = useFetch<MediaFoldersResponse>('/api/v1/media/folders')

const folderItems = computed(() => [
  { label: 'All media', value: 'all' },
  { label: `Not in a folder (${folderData.value?.unfolderedCount ?? 0})`, value: 'none' },
  ...folderTree(folderData.value?.folders ?? []).map(r => ({ label: `${r.path} (${r.folder.fileCount})`, value: r.folder.id })),
])

const sortItems = [
  { label: 'Newest first', value: 'newest' },
  { label: 'File name (A–Z)', value: 'name' },
]

async function loadPage(reset: boolean) {
  if (loading.value) return
  loading.value = true
  loadError.value = ''
  const nextPage = reset ? 1 : page.value + 1
  try {
    const query: Record<string, string | number> = { limit: PAGE_SIZE, page: nextPage, sort: sort.value }
    if (folderId.value === 'none') query.folderId = 'null'
    else if (folderId.value !== 'all') query.folderId = folderId.value
    if (props.kind !== 'any') query.kind = props.kind
    // Searched on the server, so it finds files beyond the ones loaded so far.
    if (searchTerm.value) query.q = searchTerm.value
    const res = await $fetch<{ files: MediaItem[]; total: number }>('/api/v1/media', { query })
    files.value = reset ? res.files : [...files.value, ...res.files]
    total.value = res.total
    page.value = nextPage
  }
  catch {
    loadError.value = 'Could not load the media library.'
  }
  finally {
    loading.value = false
  }
}

const search = ref('')
const searchTerm = ref('')
let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(search, (v) => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { searchTerm.value = v.trim() }, 300)
})

onMounted(() => loadPage(true))
watch([folderId, sort, searchTerm], () => loadPage(true))

const filtered = computed(() => files.value)

function toPicked(file: MediaItem): PickedFile {
  // The library's focal point travels with the image, so blocks crop around it.
  return { url: file.url, altText: file.altText ?? '', caption: file.caption ?? '', width: file.width, height: file.height, focalX: file.focalX, focalY: file.focalY }
}

// ── Multi-select ────────────────────────────────────────────────────────────
// Kept as an ordered list, so images are added in the order they were clicked.
const selectedIds = ref<string[]>([])
const selectedSet = computed(() => new Set(selectedIds.value))

function toggle(file: MediaItem) {
  selectedIds.value = selectedSet.value.has(file.id)
    ? selectedIds.value.filter(id => id !== file.id)
    : [...selectedIds.value, file.id]
}

const allShownSelected = computed(() => filtered.value.length > 0 && filtered.value.every(f => selectedSet.value.has(f.id)))

function toggleAllShown() {
  if (allShownSelected.value) {
    const shown = new Set(filtered.value.map(f => f.id))
    selectedIds.value = selectedIds.value.filter(id => !shown.has(id))
  }
  else {
    selectedIds.value = [...selectedIds.value, ...filtered.value.filter(f => !selectedSet.value.has(f.id)).map(f => f.id)]
  }
}

// Selections survive a folder switch, so the files they refer to are remembered here.
const known = new Map<string, MediaItem>()
watch(files, list => list.forEach(f => known.set(f.id, f)), { immediate: true })

function addSelected() {
  const picked = selectedIds.value.map(id => known.get(id)).filter((f): f is MediaItem => Boolean(f))
  if (picked.length) emit('selectMany', picked.map(toPicked))
}

// ── Uploading from here ──────────────────────────────────────────────────────
// Into the folder shown, if one is. One file in the single picker is chosen straight
// away (that's why it was uploaded); in the multiple picker uploads are added to the
// selection. Not useAdminAction(): failures are shown in the picker itself.
const MAX_UPLOAD_MB = 20
const uploadInput = ref<HTMLInputElement | null>(null)
const uploading = ref(false)
const uploadError = ref('')
const acceptTypes = computed(() => ({ image: 'image/*', video: 'video/*', audio: 'audio/*', document: '.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.txt,.csv', any: undefined }[props.kind]))

async function uploadPicked(e: Event) {
  const input = e.target as HTMLInputElement
  const list = Array.from(input.files ?? [])
  input.value = ''
  if (!list.length) return
  uploading.value = true
  uploadError.value = ''
  const done: Array<{ id: string; url: string; width: number | null; height: number | null }> = []
  const failed: string[] = []
  for (const file of list) {
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) {
      failed.push(`${file.name} (over ${MAX_UPLOAD_MB} MB)`)
      continue
    }
    try {
      const fd = new FormData()
      await appendFileWithVariants(fd, file)
      const stored = await $fetch<{ id: string; url: string; width: number | null; height: number | null }>('/api/v1/media/upload', { method: 'POST', body: fd })
      if (folderId.value !== 'all' && folderId.value !== 'none') {
        const url: string = `/api/v1/media/${stored.id}`
        await $fetch<Record<string, unknown>>(url, { method: 'PATCH', body: { folderId: folderId.value } })
      }
      done.push(stored)
    }
    catch (err) {
      failed.push(`${file.name} (${getErrorMessage(err, 'failed')})`)
    }
  }
  uploading.value = false
  if (failed.length) uploadError.value = `Not uploaded: ${failed.slice(0, 3).join(', ')}${failed.length > 3 ? '…' : ''}`
  if (!props.multiple && done.length === 1 && !failed.length) {
    const one = done[0]!
    emit('select', { url: one.url, width: one.width, height: one.height, altText: '', caption: '' })
    return
  }
  sort.value = 'newest'
  await loadPage(true)
  if (props.multiple) selectedIds.value = [...selectedIds.value, ...done.map(d => d.id).filter(id => !selectedSet.value.has(id))]
}

function onTileClick(file: MediaItem) {
  if (props.multiple) toggle(file)
  else emit('select', toPicked(file))
}

// ── AI image generation ──────────────────────────────────────────────────────
const canGenerateAiImage = computed(() => props.kind === 'image' || props.kind === 'any')
const showAiGenerator = ref(false)

// ── Cloudflare Stream video library tab (when kind === 'video') ──────────────
const videoSource = ref<'library' | 'stream'>('library')
const streamVideos = ref<VideoAsset[]>([])
const streamLoading = ref(false)

async function loadStreamVideos() {
  if (props.kind !== 'video') return
  streamLoading.value = true
  try {
    const query: Record<string, string> = { limit: '100' }
    if (searchTerm.value) query.q = searchTerm.value
    const list = await $fetch<VideoAsset[]>('/api/v1/media/video', { query })
    streamVideos.value = list.filter(v => v.status === 'ready')
  } catch {
    streamVideos.value = []
  } finally {
    streamLoading.value = false
  }
}

watch([videoSource, searchTerm], ([src]) => {
  if (props.kind === 'video' && src === 'stream') void loadStreamVideos()
})

function pickStreamVideo(v: VideoAsset) {
  emit('select', {
    url: `https://iframe.videodelivery.net/${v.cloudflareStreamId}`,
    altText: v.title,
    caption: v.title,
  })
}

async function onAiImageGenerated(url: string, mediaId?: string) {
  showAiGenerator.value = false
  if (!props.multiple) {
    emit('select', { url, altText: '', caption: '' })
    return
  }
  sort.value = 'newest'
  await loadPage(true)
  if (mediaId && !selectedSet.value.has(mediaId)) {
    selectedIds.value = [...selectedIds.value, mediaId]
  }
}
</script>

<template>
  <div v-if="showAiGenerator" class="space-y-3">
    <div class="flex items-center justify-between">
      <UButton variant="ghost" color="neutral" size="xs" icon="i-lucide-arrow-left" @click="showAiGenerator = false">
        Back to media library
      </UButton>
    </div>
    <MediaAiGenerateImageModal
      @generated="onAiImageGenerated"
      @close="showAiGenerator = false"
    />
  </div>

  <div v-else class="space-y-3">
    <div v-if="kind === 'video' && !multiple" class="flex items-center gap-1 border-b border-gray-200 dark:border-gray-800 pb-2">
      <UButton
        size="xs"
        :variant="videoSource === 'library' ? 'soft' : 'ghost'"
        :color="videoSource === 'library' ? 'primary' : 'neutral'"
        icon="i-lucide-file-video"
        @click="videoSource = 'library'"
      >
        Media files
      </UButton>
      <UButton
        size="xs"
        :variant="videoSource === 'stream' ? 'soft' : 'ghost'"
        :color="videoSource === 'stream' ? 'primary' : 'neutral'"
        icon="i-lucide-clapperboard"
        @click="videoSource = 'stream'"
      >
        Stream videos
      </UButton>
    </div>

    <template v-if="kind === 'video' && videoSource === 'stream'">
      <UInput v-model="search" placeholder="Search Stream videos by title…" icon="i-lucide-search" class="w-full" />
      <p v-if="streamLoading" class="text-sm text-center text-gray-400 py-4">Loading videos…</p>
      <p v-else-if="!streamVideos.length" class="text-sm text-center text-gray-400 py-4">No ready Stream videos found</p>
      <div v-else class="grid grid-cols-2 sm:grid-cols-3 gap-2 max-h-96 overflow-y-auto">
        <button
          v-for="v in streamVideos"
          :key="v.id"
          type="button"
          class="group text-left rounded-lg overflow-hidden border border-gray-200 dark:border-gray-800 hover:ring-2 ring-primary-500 transition-all bg-gray-50 dark:bg-gray-900"
          @click="pickStreamVideo(v)"
        >
          <div class="relative aspect-video bg-black flex items-center justify-center overflow-hidden">
            <img v-if="v.thumbnailUrl" :src="v.thumbnailUrl" :alt="v.title" loading="lazy" class="w-full h-full object-cover">
            <UIcon v-else name="i-lucide-video" class="w-6 h-6 text-gray-500" />
            <span v-if="v.duration" class="absolute bottom-1 right-1 px-1 py-0.5 rounded bg-black/75 text-[10px] text-white">
              {{ formatDuration(v.duration) }}
            </span>
          </div>
          <p class="p-1.5 text-xs font-medium text-gray-900 dark:text-white truncate">{{ v.title }}</p>
        </button>
      </div>
    </template>

    <template v-else>
    <div class="flex flex-wrap gap-2">
      <UInput v-model="search" placeholder="Search by name, alt text or caption…" icon="i-lucide-search" class="flex-1 min-w-40" />
      <USelect v-model="folderId" :items="folderItems" class="w-52" aria-label="Folder" />
      <USelect v-model="sort" :items="sortItems" class="w-40" aria-label="Sort order" />
      <UButton v-if="canGenerateAiImage" icon="i-lucide-image-plus" variant="outline" @click="showAiGenerator = true">AI Image</UButton>
      <UButton icon="i-lucide-upload" variant="outline" :loading="uploading" @click="uploadInput?.click()">Upload</UButton>
      <input ref="uploadInput" type="file" class="hidden" :accept="acceptTypes" :multiple="multiple" aria-label="Upload files" @change="uploadPicked">
    </div>
    <p v-if="uploadError" class="text-xs text-red-500">{{ uploadError }}</p>

    <div v-if="multiple" class="flex items-center justify-between text-xs text-gray-500">
      <button type="button" class="hover:text-primary-500 disabled:opacity-40" :disabled="!filtered.length" @click="toggleAllShown">
        {{ allShownSelected ? 'Deselect all shown' : `Select all ${filtered.length} shown` }}
      </button>
      <span v-if="selectedIds.length">{{ selectedIds.length }} selected</span>
    </div>

    <div class="grid grid-cols-4 sm:grid-cols-5 gap-2 max-h-96 overflow-y-auto">
      <button
        v-for="file in filtered"
        :key="file.id"
        type="button"
        class="relative aspect-square rounded-lg overflow-hidden bg-gray-100 dark:bg-gray-800 hover:ring-2 ring-primary-500 transition-all"
        :class="selectedSet.has(file.id) ? 'ring-2' : ''"
        :aria-pressed="multiple ? selectedSet.has(file.id) : undefined"
        :title="file.originalName"
        @click="onTileClick(file)"
      >
        <img
          v-if="file.mimeType.startsWith('image/')"
          :src="mediaThumbUrl(file)"
          :alt="file.altText || file.originalName"
          loading="lazy"
          class="w-full h-full object-cover"
        >
        <div v-else class="w-full h-full flex items-center justify-center">
          <UIcon name="i-lucide-file" class="w-6 h-6 text-gray-300" />
        </div>
        <span
          v-if="multiple && selectedSet.has(file.id)"
          class="absolute top-1 right-1 min-w-5 h-5 px-1 rounded-full bg-primary-500 text-white text-[10px] font-semibold flex items-center justify-center"
        >
          {{ selectedIds.indexOf(file.id) + 1 }}
        </span>
      </button>
    </div>

    <p v-if="loadError" class="text-sm text-center text-red-500 py-2">{{ loadError }}</p>
    <p v-else-if="!loading && !filtered.length" class="text-sm text-center text-gray-400 py-4">No media found</p>

    <div class="flex items-center justify-between gap-2">
      <UButton
        v-if="files.length < total"
        variant="ghost"
        size="sm"
        :loading="loading"
        @click="loadPage(false)"
      >
        Load more ({{ files.length }} of {{ total }})
      </UButton>
      <span v-else />
      <UButton
        v-if="multiple"
        size="sm"
        icon="i-lucide-plus"
        :disabled="!selectedIds.length"
        @click="addSelected"
      >
        Add {{ selectedIds.length || '' }} {{ selectedIds.length === 1 ? 'image' : 'images' }}
      </UButton>
    </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import type { VideoAsset } from '#shared/lib/media-types'
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Videos' })


const { run, isRunning } = useAdminAction()
const { can } = useSiteRole()
const fileInput = ref<HTMLInputElement>()

// Check Stream credentials before showing upload controls
// `account: 'platform'` = a hosted site using the platform's Stream account, within its
// plan's video minutes; `message` says why uploading is off when the plan doesn't allow it.
const { data: streamStatus } = await useFetch<{ configured: boolean; account: 'site' | 'platform' | null; message: string | null; minutesLeft?: number | null }>('/api/v1/media/video/configured')
const streamConfigured = computed(() => streamStatus.value?.configured ?? false)
const planMessage = computed(() => streamStatus.value?.message ?? null)

// Fetch videos: a page of 100 at a time, found by title.
const VIDEO_PAGE = 100
const videoSearch = ref('')
const videoSearchTerm = ref('')
let videoSearchTimer: ReturnType<typeof setTimeout> | undefined
watch(videoSearch, (v) => {
  clearTimeout(videoSearchTimer)
  videoSearchTimer = setTimeout(() => { videoSearchTerm.value = v.trim() }, 300)
})
const videoPage = ref(1)
watch(videoSearchTerm, () => { videoPage.value = 1 })
const { data: videos, refresh } = await useFetch<VideoAsset[]>('/api/v1/media/video', {
  query: computed(() => ({ limit: String(VIDEO_PAGE), page: String(videoPage.value), ...(videoSearchTerm.value ? { q: videoSearchTerm.value } : {}) })),
  watch: [videoSearchTerm, videoPage],
})
// A full page means there may be another.
const hasNextVideoPage = computed(() => (videos.value?.length ?? 0) === VIDEO_PAGE)

// Poller for processing videos — no completion predicate (there's always another
// video that could start processing later) and no timeout, so it just does
// conditional background sync work for as long as the page stays mounted; the
// shared usePollingUntil() composable handles interval/cleanup, `until: () => false`
// means it only ever stops via its own stop() (never called here) or on unmount.
const videoPoller = usePollingUntil({
  intervalMs: 6000,
  until: () => false,
  onTick: async () => {
    const processing = videos.value?.filter(v => v.status === 'processing' || v.status === 'uploading')
    if (processing && processing.length > 0) {
      // Not useAdminAction(): a background check every few seconds. One failed check
      // (offline for a moment, a deleted video) is retried on the next tick, not toasted.
      await Promise.allSettled(
        processing.map(v => $fetch(`/api/v1/media/video/${v.id}`)),
      )
      await refresh().catch(() => {})
    }
  },
})

onMounted(() => {
  videoPoller.start()
})

const { uploading, progress, statusText, streamError, uploadMany, cancel } = useVideoUpload(async () => {
  await refresh()
  videoPoller.start()
})

// Warn before leaving or closing the tab mid-upload.
useUnsavedChangesGuard(() => uploading.value, {
  title: 'Leave and cancel the upload?',
  description: 'A video upload is still in progress.',
  confirmLabel: 'Leave and cancel',
  color: 'error',
})

const isDragging = ref(false)

async function handleUpload(e: Event) {
  const input = e.target as HTMLInputElement
  if (!input.files?.length) return
  const picked = Array.from(input.files)
  if (fileInput.value) fileInput.value.value = ''
  await uploadMany(picked)
}

async function onVideoDrop(e: DragEvent) {
  e.preventDefault()
  isDragging.value = false
  if (!streamConfigured.value || uploading.value) return
  const dropped = Array.from(e.dataTransfer?.files ?? []).filter(f => f.type.startsWith('video/'))
  if (!dropped.length) return
  await uploadMany(dropped)
}

// Form editing details
const showDetailModal = ref(false)
const selectedVideo = ref<VideoAsset | null>(null)
const editTitle = ref('')
const editPrivate = ref(false)
const editThumbnailUrl = ref('')
const savingDetail = computed(() => isRunning('save'))
const deletingDetail = computed(() => isRunning('delete'))

function openDetail(video: VideoAsset) {
  selectedVideo.value = video
  editTitle.value = video.title
  editPrivate.value = video.isPrivate
  editThumbnailUrl.value = video.thumbnailUrl ?? ''
  showDetailModal.value = true
}

async function saveDetail() {
  if (!selectedVideo.value) return
  const id = selectedVideo.value.id
  await run(async () => {
    const url: string = `/api/v1/media/video/${id}`
    await $fetch<Record<string, unknown>>(url, {
      method: 'PATCH',
      body: {
        title: editTitle.value,
        isPrivate: editPrivate.value,
        thumbnailUrl: editThumbnailUrl.value.trim() || null,
      },
    })
    await refresh()
    showDetailModal.value = false
  }, { successTitle: 'Video details updated', errorTitle: "Couldn't save details", key: 'save' })
}

async function deleteVideo() {
  if (!selectedVideo.value) return
  // Pages showing it would show visitors a black "Video not found" box (QA GAP-012).
  let usedOn: string[] = []
  try {
    const url: string = `/api/v1/media/video/${selectedVideo.value.id}?usage=1`
    const res = await $fetch<{ usage?: { items: { title: string }[] } }>(url)
    usedOn = (res.usage?.items ?? []).map(i => i.title || 'Untitled')
  }
  catch { /* the check is a courtesy; the confirm below still asks */ }
  const where = usedOn.length
    ? ` It's shown on ${usedOn.length === 1 ? 'this page' : `these ${usedOn.length} pages`}: ${usedOn.slice(0, 5).join(', ')}${usedOn.length > 5 ? '…' : ''}. Visitors there will see "Video not found" until you take it out.`
    : ''
  const ok = await useConfirm().confirm({
    title: `Delete "${selectedVideo.value.title}"?`,
    description: `This will delete the video permanently from Cloudflare Stream and NuxFlow.${where}`,
    confirmLabel: usedOn.length ? 'Delete anyway' : 'Delete',
  })
  if (!ok) return
  const id = selectedVideo.value.id
  await run(async () => {
    await $fetch<Record<string, unknown>>(`/api/v1/media/video/${id}`, { method: 'DELETE' })
    await refresh()
    showDetailModal.value = false
  }, { successTitle: 'Video deleted', errorTitle: "Couldn't delete video", key: 'delete' })
}

// Video Player Modal
const showPlayerModal = ref(false)
const playerVideo = ref<VideoAsset | null>(null)

function playVideo(video: VideoAsset) {
  playerVideo.value = video
  showPlayerModal.value = true
}
</script>

<template>
  <AdminPage
    title="Videos"
    description="Manage and upload adaptive streaming videos powered by Cloudflare Stream."
    width="wide"
  >
    <template #actions>
      <UButton
        v-if="!uploading"
        icon="i-lucide-upload"
        color="primary"
        :disabled="!streamConfigured"
        @click="fileInput?.click()"
      >
        Upload Video
      </UButton>
      <UButton
        v-else
        icon="i-lucide-loader-2"
        disabled
        loading
        color="primary"
      >
        Uploading...
      </UButton>
      <input
        ref="fileInput"
        type="file"
        accept="video/*"
        multiple
        class="sr-only"
        @change="handleUpload"
      >
    </template>

    <!-- Stream not configured banner -->
    <UAlert
      v-if="!streamConfigured && planMessage"
      icon="i-lucide-video-off"
      color="neutral"
      variant="soft"
      title="Video uploads aren't included"
      :description="planMessage"
    />
    <UAlert
      v-else-if="!streamConfigured"
      icon="i-lucide-triangle-alert"
      color="warning"
      variant="soft"
      title="Cloudflare Stream is not configured"
      description="Video uploads are disabled until you add your Account ID and Stream API token."
    >
      <template #description>
        Video uploads are disabled until you add your Account ID and Stream API token.
        <template v-if="can('admin')"><NuxtLink to="/admin/settings?tab=Media" class="underline font-medium ml-1">Go to Settings → Media</NuxtLink> to set them up.</template>
      </template>
    </UAlert>
    <p v-else-if="streamStatus?.account === 'platform' && streamStatus.minutesLeft != null" class="text-sm text-gray-500 dark:text-gray-400">
      Your plan has {{ streamStatus.minutesLeft.toLocaleString() }} minutes of video storage left.
    </p>

    <!-- Stream quota / billing or plan error -->
    <UAlert
      v-if="streamError"
      icon="i-lucide-credit-card"
      color="error"
      variant="soft"
      title="Couldn't upload the video"
      :description="streamError"
    >
      <template #description>
        {{ streamError }}
        <a
          v-if="streamStatus?.account !== 'platform'"
          href="https://dash.cloudflare.com/?to=/:account/stream"
          target="_blank"
          rel="noopener"
          class="underline font-medium ml-1"
        >Open Cloudflare Stream dashboard →</a>
      </template>
    </UAlert>

    <!-- Upload Progress Overlay (Glassmorphism card) -->
    <div
      v-if="uploading"
      class="rounded-xl border border-primary-500/20 bg-primary-50/10 dark:bg-primary-950/10 p-5 backdrop-blur-md"
    >
      <div class="flex items-center justify-between gap-2 mb-2">
        <span class="text-sm font-semibold text-primary-600 dark:text-primary-400 flex items-center gap-2 min-w-0 truncate">
          <UIcon name="i-lucide-clapperboard" class="w-4 h-4 animate-bounce shrink-0" />
          <span class="truncate">{{ statusText }}</span>
        </span>
        <div class="flex items-center gap-2 shrink-0">
          <span class="text-xs text-gray-500 tabular-nums">{{ progress }}%</span>
          <UButton size="xs" variant="ghost" color="error" icon="i-lucide-x" @click="cancel">Cancel</UButton>
        </div>
      </div>
      <div class="w-full bg-gray-200 dark:bg-gray-800 rounded-full h-2.5 overflow-hidden">
        <div
          class="bg-primary-500 h-2.5 rounded-full transition-all duration-300"
          :style="{ width: `${progress}%` }"
        />
      </div>
    </div>

    <!-- Drag & drop upload zone -->
    <div
      v-if="streamConfigured && !uploading"
      class="border-2 border-dashed rounded-xl p-5 text-center transition-colors cursor-pointer"
      :class="isDragging ? 'border-primary-500 bg-primary-50/40 dark:bg-primary-950/20' : 'border-gray-200 dark:border-gray-800 hover:border-primary-400'"
      @dragover.prevent="isDragging = true"
      @dragleave="isDragging = false"
      @drop="onVideoDrop"
      @click="fileInput?.click()"
    >
      <UIcon name="i-lucide-upload-cloud" class="w-7 h-7 text-gray-300 dark:text-gray-600 mx-auto mb-1" />
      <p class="text-sm text-gray-500 dark:text-gray-400">
        Drop one or more videos here or <span class="text-primary-500 font-medium">browse</span>
      </p>
      <p class="text-xs text-gray-400 mt-0.5">Resumable uploads to Cloudflare Stream</p>
    </div>

    <UInput v-if="(videos && videos.length) || videoSearchTerm || videoPage > 1" v-model="videoSearch" icon="i-lucide-search" placeholder="Find by title…" size="sm" class="w-64" aria-label="Find videos" />

    <!-- Main Grid -->
    <div v-if="videos && videos.length" class="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-4">
      <AdminMediaVideoCard
        v-for="video in videos"
        :key="video.id"
        :video="video"
        @open-detail="openDetail(video)"
        @play="playVideo(video)"
      />
    </div>

    <!-- Empty state -->
    <div
      v-else
      class="text-center py-20 bg-gray-50/50 dark:bg-gray-900/20 rounded-2xl border border-dashed border-gray-200 dark:border-gray-800"
    >
      <UIcon
        :name="streamConfigured ? 'i-lucide-video' : 'i-lucide-video-off'"
        class="w-12 h-12 mx-auto text-gray-300 dark:text-gray-700 mb-3"
      />
      <h3 class="text-md font-semibold text-gray-700 dark:text-gray-300">
        {{ streamConfigured ? 'No videos uploaded yet' : planMessage ? 'No video uploads on this plan' : 'Cloudflare Stream not configured' }}
      </h3>
      <p class="text-sm text-gray-500 dark:text-gray-500 mt-1 max-w-sm mx-auto">
        <template v-if="streamConfigured">
          Upload your first video to begin adaptive bitrate delivery.
        </template>
        <template v-else-if="planMessage">
          You can still show YouTube and Vimeo videos with the Video block on any page.
        </template>
        <template v-else-if="can('admin')">
          Add your Account ID and Stream API token in
          <NuxtLink to="/admin/settings?tab=Media" class="underline">Settings → Media</NuxtLink>
          to enable video uploads.
        </template>
      </p>
      <div class="mt-6">
        <UButton
          v-if="streamConfigured && !uploading"
          icon="i-lucide-upload"
          @click="fileInput?.click()"
        >
          Upload first video
        </UButton>
        <UButton
          v-else-if="!streamConfigured && !planMessage && can('admin')"
          icon="i-lucide-settings"
          variant="soft"
          to="/admin/settings?tab=Media"
        >
          Go to Settings
        </UButton>
      </div>
    </div>

    <div v-if="videoPage > 1 || hasNextVideoPage" class="flex items-center justify-center gap-3 text-sm">
      <UButton size="xs" variant="outline" color="neutral" icon="i-lucide-chevron-left" :disabled="videoPage <= 1" aria-label="Previous page" @click="videoPage--" />
      <span class="text-gray-500">Page {{ videoPage }}</span>
      <UButton size="xs" variant="outline" color="neutral" icon="i-lucide-chevron-right" :disabled="!hasNextVideoPage" aria-label="Next page" @click="videoPage++" />
    </div>

    <AdminMediaVideoDetailModal
      v-model:open="showDetailModal"
      v-model:edit-title="editTitle"
      v-model:edit-private="editPrivate"
      v-model:edit-thumbnail-url="editThumbnailUrl"
      :video="selectedVideo"
      :saving="savingDetail"
      :deleting="deletingDetail"
      :can-edit="can('editor')"
      @save="saveDetail"
      @delete="deleteVideo"
    />

    <AdminMediaVideoPlayerModal
      v-model:open="showPlayerModal"
      :video="playerVideo"
    />
  </AdminPage>
</template>

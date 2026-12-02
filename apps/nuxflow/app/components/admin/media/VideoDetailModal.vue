<script setup lang="ts">
import type { VideoAsset } from '#shared/lib/media-types'

interface CaptionTrack {
  language: string
  label: string
  status?: string
  generated?: boolean
}

const open = defineModel<boolean>('open', { required: true })
const editTitle = defineModel<string>('editTitle', { required: true })
const editPrivate = defineModel<boolean>('editPrivate', { required: true })
const editThumbnailUrl = defineModel<string>('editThumbnailUrl', { required: true })

const props = defineProps<{
  video: VideoAsset | null
  saving: boolean
  deleting: boolean
  canEdit?: boolean
}>()
const editable = computed(() => props.canEdit !== false)

const emit = defineEmits<{
  save: []
  delete: []
}>()

const toast = useToast()
const { run, isRunning } = useAdminAction()
const showThumbPicker = ref(false)

async function copyStreamUrl(streamId: string) {
  const url = `https://iframe.videodelivery.net/${streamId}`
  await navigator.clipboard.writeText(url)
  toast.add({ title: 'URL copied!', description: 'Paste it into a Canvas Video block.', color: 'success' })
}

// ── Captions (WebVTT) ────────────────────────────────────────────────────────
const captions = ref<CaptionTrack[]>([])
const captionsLoading = ref(false)
const captionLang = ref('en')
const captionInput = ref<HTMLInputElement | null>(null)
const uploadingCaption = computed(() => isRunning('uploadCaption'))

async function loadCaptions() {
  if (!props.video || props.video.status !== 'ready') {
    captions.value = []
    return
  }
  captionsLoading.value = true
  try {
    const url: string = `/api/v1/media/video/${props.video.id}/captions`
    const res = await $fetch<{ captions: CaptionTrack[] }>(url)
    captions.value = res.captions ?? []
  } catch {
    captions.value = []
  } finally {
    captionsLoading.value = false
  }
}

watch([open, () => props.video?.id], ([isOpen]) => {
  if (isOpen) void loadCaptions()
})

async function onCaptionFilePicked(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !props.video) return
  const videoId = props.video.id
  await run(async () => {
    const fd = new FormData()
    fd.append('language', captionLang.value.trim().toLowerCase() || 'en')
    fd.append('file', file)
    const url: string = `/api/v1/media/video/${videoId}/captions`
    await $fetch<Record<string, unknown>>(url, { method: 'POST', body: fd })
    await loadCaptions()
  }, { successTitle: 'Captions uploaded', errorTitle: "Couldn't upload captions", key: 'uploadCaption' })
}

async function removeCaption(lang: string) {
  if (!props.video) return
  const videoId = props.video.id
  await run(async () => {
    const url: string = `/api/v1/media/video/${videoId}/captions/${encodeURIComponent(lang)}`
    await $fetch<Record<string, unknown>>(url, { method: 'DELETE' })
    await loadCaptions()
  }, { successTitle: 'Captions removed', errorTitle: "Couldn't remove captions", key: `delCaption:${lang}` })
}
</script>

<template>
  <UModal v-model:open="open" title="Edit Video Details">
    <template #body>
      <div v-if="video" class="space-y-4">
        <UAlert
          v-if="video.watchPaused"
          icon="i-lucide-pause-circle"
          color="warning"
          variant="soft"
          title="Paused — monthly watch limit reached"
          description="Public playback is paused until your plan's monthly watch allowance resets or is upgraded."
        />

        <div class="flex gap-4 items-start pb-4 border-b border-gray-100 dark:border-gray-800">
          <div class="w-24 aspect-video rounded-lg overflow-hidden bg-black shrink-0 flex items-center justify-center">
            <img
              v-if="editThumbnailUrl || video.thumbnailUrl"
              :src="editThumbnailUrl || video.thumbnailUrl || ''"
              class="w-full h-full object-cover"
            >
            <UIcon v-else name="i-lucide-video" class="w-8 h-8 text-gray-600" />
          </div>
          <div class="text-xs text-gray-500 dark:text-gray-400 space-y-1">
            <p class="flex items-center gap-1.5">
              <span class="font-medium shrink-0">Stream URL:</span>
              <code class="bg-gray-100 dark:bg-gray-800 px-1 py-0.5 rounded truncate max-w-[140px]" :title="`https://iframe.videodelivery.net/${video.cloudflareStreamId}`">
                {{ video.cloudflareStreamId }}
              </code>
              <UButton
                icon="i-lucide-copy"
                size="xs"
                variant="ghost"
                color="neutral"
                title="Copy video URL for use in Canvas Video block"
                @click="copyStreamUrl(video.cloudflareStreamId)"
              />
            </p>
            <p><span class="font-medium">Duration:</span> {{ formatDuration(video.duration) }}</p>
            <p><span class="font-medium">Size:</span> {{ formatBytes(video.size) }}</p>
          </div>
        </div>

        <UFormField label="Video Title">
          <UInput v-model="editTitle" :disabled="!editable" placeholder="Enter a descriptive title..." class="w-full" />
        </UFormField>

        <UFormField label="Custom thumbnail" help="Optional poster image shown in the library. Leave blank for Stream's default frame.">
          <div class="flex gap-2">
            <UInput v-model="editThumbnailUrl" :disabled="!editable" placeholder="https://… or choose from Media Library" class="flex-1" />
            <UButton v-if="editable" size="sm" variant="outline" icon="i-lucide-image" @click="showThumbPicker = true">Library</UButton>
            <UButton v-if="editable && editThumbnailUrl" size="sm" variant="ghost" color="neutral" icon="i-lucide-x" aria-label="Clear thumbnail" @click="editThumbnailUrl = ''" />
          </div>
        </UFormField>

        <UFormField
          label="Private video"
          help="Plays only on this site's own pages, for visitors who can see that page — a copied or forwarded link won't play. Videos on password-protected and members-only pages are made private automatically."
        >
          <USwitch v-model="editPrivate" :disabled="!editable" />
        </UFormField>

        <!-- Captions (WebVTT) -->
        <div v-if="video?.status === 'ready'" class="pt-3 border-t border-gray-100 dark:border-gray-800 space-y-2">
          <div class="flex items-center justify-between">
            <span class="text-sm font-medium text-gray-900 dark:text-white">Captions (.vtt)</span>
            <div v-if="editable" class="flex items-center gap-1.5">
              <UInput v-model="captionLang" size="xs" class="w-16" placeholder="en" aria-label="Caption language code" title="BCP-47 language code (e.g. en, es, fr)" />
              <UButton size="xs" variant="outline" icon="i-lucide-subtitles" :loading="uploadingCaption" @click="captionInput?.click()">
                Upload .vtt
              </UButton>
              <input ref="captionInput" type="file" accept=".vtt,text/vtt" class="sr-only" @change="onCaptionFilePicked">
            </div>
          </div>
          <p v-if="captionsLoading" class="text-xs text-gray-400 italic">Loading captions…</p>
          <p v-else-if="!captions.length" class="text-xs text-gray-400">No caption tracks uploaded yet.</p>
          <ul v-else class="divide-y divide-gray-100 dark:divide-gray-800 rounded border border-gray-200 dark:border-gray-800">
            <li v-for="track in captions" :key="track.language" class="flex items-center justify-between px-2.5 py-1.5 text-xs">
              <span class="font-medium text-gray-700 dark:text-gray-200">
                {{ track.label || track.language }}
                <span class="text-gray-400 ml-1">({{ track.language }})</span>
              </span>
              <UButton
                v-if="editable"
                size="xs"
                variant="ghost"
                color="error"
                icon="i-lucide-trash-2"
                aria-label="Remove caption track"
                @click="removeCaption(track.language)"
              />
            </li>
          </ul>
        </div>
      </div>
    </template>

    <template #footer>
      <div class="flex justify-between w-full">
        <UButton
          v-if="editable"
          color="error"
          variant="ghost"
          icon="i-lucide-trash-2"
          :loading="deleting"
          @click="emit('delete')"
        >
          Delete Permanently
        </UButton>
        <div v-else />
        <div class="flex gap-2">
          <UButton variant="ghost" @click="open = false">{{ editable ? 'Cancel' : 'Close' }}</UButton>
          <UButton v-if="editable" :loading="saving" color="primary" @click="emit('save')">Save changes</UButton>
        </div>
      </div>
    </template>
  </UModal>

  <UModal v-model:open="showThumbPicker" title="Select Thumbnail Image">
    <template #body>
      <EditorMediaPicker
        kind="image"
        @select="(f) => { editThumbnailUrl = f.url; showThumbPicker = false }"
      />
    </template>
  </UModal>
</template>

<script setup lang="ts">
import type { ExifData, MediaItem } from '#shared/lib/media-types'
// File-detail modal (preview + focal-point + rotate/crop + replace/download + EXIF +
// editable filename/alt/caption/folder) extracted from media/index.vue.
export interface MediaDetailForm {
  originalName: string
  altText: string
  caption: string
  folderId: string | null
  focalX: number | null
  focalY: number | null
}

const open = defineModel<boolean>('open', { required: true })
const form = defineModel<MediaDetailForm>('form', { required: true })

const props = defineProps<{
  file: MediaItem | null
  folderOptions: { label: string, value: string | null }[]
  loading: boolean
  saving: boolean
  deleting: boolean
  replacing?: boolean
  aiLoading: boolean
  /** Deleting is editor+; editing alt text and the rest is author+ (server checks the same). */
  canDelete?: boolean
  canEdit?: boolean
}>()

const emit = defineEmits<{
  save: []
  delete: []
  replace: [file: File]
  'generate-alt-text': []
}>()

const copied = ref(false)
const previewImg = ref<HTMLImageElement | null>(null)
const replaceInput = ref<HTMLInputElement | null>(null)
const transforming = ref(false)

function isImage(mime: string) { return mime.startsWith('image/') }
function isAudio(mime: string) { return mime.startsWith('audio/') }
function isVideo(mime: string) { return mime.startsWith('video/') }
function isPdf(mime: string) { return mime === 'application/pdf' }
function isRasterImage(mime: string) { return isImage(mime) && mime !== 'image/svg+xml' && mime !== 'image/gif' }

function copyUrl(url: string) {
  window.navigator.clipboard.writeText(url)
  copied.value = true
  setTimeout(() => { copied.value = false }, 2000)
}

function handleImageClick(event: MouseEvent) {
  const img = previewImg.value
  if (!img) return
  const rect = img.getBoundingClientRect()
  const x = Math.max(0, Math.min(event.clientX - rect.left, rect.width))
  const y = Math.max(0, Math.min(event.clientY - rect.top, rect.height))
  form.value = {
    ...form.value,
    focalX: Math.round((x / rect.width) * 100),
    focalY: Math.round((y / rect.height) * 100),
  }
}

function resetFocalPoint() {
  form.value = { ...form.value, focalX: null, focalY: null }
}

function onReplacePicked(e: Event) {
  const input = e.target as HTMLInputElement
  const picked = input.files?.[0]
  input.value = ''
  if (picked) emit('replace', picked)
}

// ── Client-side rotate & crop via <canvas> ───────────────────────────────────
// Loads the image into an offscreen canvas, applies a 90° rotation or focal-point-centered
// aspect crop, and emits `replace` with the resulting File so it updates in storage cleanly.
const toast = useToast()

async function loadImageBitmap(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('Could not load image for editing (check CORS on external R2 domains).'))
    img.src = url
  })
}

async function canvasToFile(canvas: HTMLCanvasElement, file: MediaItem): Promise<File> {
  const outMime = file.mimeType === 'image/png' || file.mimeType === 'image/webp' ? file.mimeType : 'image/jpeg'
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, outMime, 0.92))
  if (!blob) throw new Error('Could not encode edited image.')
  return new File([blob], file.originalName, { type: outMime })
}

async function rotateImage(degrees: 90 | -90) {
  if (!props.file || transforming.value) return
  transforming.value = true
  try {
    const img = await loadImageBitmap(props.file.url)
    const canvas = document.createElement('canvas')
    canvas.width = img.naturalHeight
    canvas.height = img.naturalWidth
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas unavailable')
    ctx.translate(canvas.width / 2, canvas.height / 2)
    ctx.rotate((degrees * Math.PI) / 180)
    ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2)
    const nextFile = await canvasToFile(canvas, props.file)
    emit('replace', nextFile)
  }
  catch (err) {
    toast.add({ title: "Couldn't rotate image", description: getErrorMessage(err, 'Try downloading and re-uploading.'), color: 'error' })
  }
  finally {
    transforming.value = false
  }
}

const CROP_RATIOS: Array<{ label: string; ratio: number }> = [
  { label: '1:1', ratio: 1 },
  { label: '4:3', ratio: 4 / 3 },
  { label: '3:2', ratio: 3 / 2 },
  { label: '16:9', ratio: 16 / 9 },
]

async function cropImageToRatio(targetRatio: number) {
  if (!props.file || transforming.value) return
  transforming.value = true
  try {
    const img = await loadImageBitmap(props.file.url)
    const srcW = img.naturalWidth
    const srcH = img.naturalHeight
    const srcRatio = srcW / srcH
    let cropW = srcW
    let cropH = srcH
    if (srcRatio > targetRatio) {
      cropW = Math.round(srcH * targetRatio)
    }
    else {
      cropH = Math.round(srcW / targetRatio)
    }
    const fx = (form.value.focalX ?? 50) / 100
    const fy = (form.value.focalY ?? 50) / 100
    const sx = Math.max(0, Math.min(srcW - cropW, Math.round(srcW * fx - cropW / 2)))
    const sy = Math.max(0, Math.min(srcH - cropH, Math.round(srcH * fy - cropH / 2)))
    const canvas = document.createElement('canvas')
    canvas.width = cropW
    canvas.height = cropH
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('Canvas unavailable')
    ctx.drawImage(img, sx, sy, cropW, cropH, 0, 0, cropW, cropH)
    const nextFile = await canvasToFile(canvas, props.file)
    emit('replace', nextFile)
  }
  catch (err) {
    toast.add({ title: "Couldn't crop image", description: getErrorMessage(err, 'Try downloading and re-uploading.'), color: 'error' })
  }
  finally {
    transforming.value = false
  }
}

// Vision-model focal point (POST /api/v1/ai/suggest-focal-point) — fills the form like a
// click on the preview would; nothing is saved until the editor clicks Save.
const { run, isRunning } = useAdminAction()
const focalAiLoading = computed(() => isRunning('focal'))
async function suggestFocalPoint() {
  if (!props.file) return
  const mediaId = props.file.id
  await run(async () => {
    const res = await $fetch<{ focalX: number; focalY: number }>('/api/v1/ai/suggest-focal-point', {
      method: 'POST',
      body: { mediaId },
    })
    form.value = { ...form.value, focalX: res.focalX, focalY: res.focalY }
  }, { errorTitle: "Couldn't suggest a focal point", key: 'focal' })
}

const detailExif = computed<ExifData | null>(() => {
  const meta = props.file?.metadata
  return (meta && typeof meta === 'object' && meta.exif) ? (meta.exif as ExifData) : null
})

// Reset the "Copied!" affordance whenever a different file is opened.
watch(() => props.file?.id, () => { copied.value = false })
</script>

<template>
  <UModal v-model:open="open" :title="file?.originalName ?? ''" size="lg">
    <template #body>
      <div v-if="file" class="space-y-4">
        <div class="flex flex-col sm:flex-row gap-4">
          <!-- Preview -->
          <div class="shrink-0 space-y-2">
            <div
              class="relative w-48 h-48 rounded-lg overflow-hidden bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 flex items-center justify-center group"
              :class="isImage(file.mimeType) && canEdit ? 'cursor-crosshair' : ''"
            >
              <img
                v-if="isImage(file.mimeType)"
                ref="previewImg"
                :src="file.url"
                :alt="form.altText || file.originalName"
                class="w-full h-full object-cover pointer-events-auto"
                :style="{ objectPosition: `${form.focalX ?? 50}% ${form.focalY ?? 50}%` }"
                @click="canEdit && handleImageClick($event)"
              >
              <!-- Focal point crosshair — positioned in container, which matches object-cover coords 1:1 -->
              <div
                v-if="isImage(file.mimeType) && form.focalX !== null && form.focalY !== null"
                class="absolute w-5 h-5 border-2 border-white rounded-full -translate-x-1/2 -translate-y-1/2 pointer-events-none shadow-lg ring-1 ring-primary-500"
                :style="{ left: form.focalX + '%', top: form.focalY + '%' }"
              >
                <div class="absolute inset-0 flex items-center justify-center">
                  <div class="w-1 h-1 bg-primary-500 rounded-full" />
                </div>
              </div>
              <video
                v-else-if="isVideo(file.mimeType)"
                :src="file.url"
                controls
                preload="metadata"
                class="w-full h-full object-contain bg-black"
              />
              <div v-else-if="isAudio(file.mimeType)" class="w-full px-2 flex flex-col items-center gap-2">
                <UIcon name="i-lucide-music" class="w-8 h-8 text-primary-500" />
                <audio :src="file.url" controls preload="metadata" class="w-full" />
              </div>
              <iframe
                v-else-if="isPdf(file.mimeType)"
                :src="file.url"
                :title="file.originalName"
                class="w-full h-full border-0 bg-white"
              />
              <UIcon v-else name="i-lucide-file" class="w-10 h-10 text-gray-400" />
            </div>

            <!-- Rotate & Crop controls for raster images -->
            <div v-if="canEdit && isRasterImage(file.mimeType)" class="w-48 space-y-1.5">
              <div class="flex items-center gap-1">
                <UButton
                  size="xs"
                  variant="outline"
                  color="neutral"
                  icon="i-lucide-rotate-ccw"
                  class="flex-1"
                  :loading="transforming || replacing"
                  title="Rotate 90° left"
                  @click="rotateImage(-90)"
                >
                  Left
                </UButton>
                <UButton
                  size="xs"
                  variant="outline"
                  color="neutral"
                  icon="i-lucide-rotate-cw"
                  class="flex-1"
                  :loading="transforming || replacing"
                  title="Rotate 90° right"
                  @click="rotateImage(90)"
                >
                  Right
                </UButton>
              </div>
              <div class="flex items-center gap-1">
                <UButton
                  v-for="crop in CROP_RATIOS"
                  :key="crop.label"
                  size="xs"
                  variant="soft"
                  color="neutral"
                  class="flex-1 justify-center px-1"
                  :disabled="transforming || replacing"
                  :title="`Crop to ${crop.label} around focal point`"
                  @click="cropImageToRatio(crop.ratio)"
                >
                  {{ crop.label }}
                </UButton>
              </div>
            </div>
          </div>

          <!-- Metadata -->
          <div class="flex-1 space-y-1 text-sm min-w-0">
            <p class="text-gray-500 dark:text-gray-400 truncate">{{ file.originalName }}</p>
            <p class="text-gray-400 text-xs">{{ file.mimeType }} · {{ formatBytes(file.size) }}</p>
            <p v-if="file.width && file.height" class="text-gray-400 text-xs">{{ file.width }} × {{ file.height }} px</p>
            <p class="text-gray-400 text-xs">
              {{ formatLocalDate(file.createdAt) }}
              <template v-if="file.uploader">
                · Uploaded by {{ file.uploader.name || file.uploader.email }}
              </template>
            </p>
            <div class="flex flex-wrap items-center gap-1.5 pt-1.5">
              <UButton
                size="xs"
                variant="outline"
                :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
                :color="copied ? 'success' : 'neutral'"
                @click="copyUrl(file.url)"
              >
                {{ copied ? 'Copied!' : 'Copy URL' }}
              </UButton>
              <UButton
                size="xs"
                variant="outline"
                color="neutral"
                icon="i-lucide-download"
                :to="file.url"
                :download="file.originalName"
                target="_blank"
                external
              >
                Download
              </UButton>
              <UButton
                v-if="canEdit"
                size="xs"
                variant="outline"
                color="neutral"
                icon="i-lucide-replace"
                :loading="replacing || transforming"
                @click="replaceInput?.click()"
              >
                Replace file
              </UButton>
              <input ref="replaceInput" type="file" class="sr-only" @change="onReplacePicked">
            </div>
            <div v-if="isImage(file.mimeType)" class="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-gray-800/50 px-2.5 py-1 rounded mt-2 border border-gray-100 dark:border-gray-800">
              <span v-if="form.focalX !== null && form.focalY !== null">Focal: {{ form.focalX }}%, {{ form.focalY }}%</span>
              <span v-else class="italic text-gray-400">{{ canEdit ? 'Click preview to set focal point' : 'No focal point set' }}</span>
              <span v-if="canEdit" class="flex items-center gap-1">
                <UButton size="xs" variant="ghost" icon="i-lucide-sparkles" class="h-5 p-1" :loading="focalAiLoading" aria-label="Suggest focal point with AI" title="Suggest focal point with AI" @click="suggestFocalPoint" />
                <UButton v-if="form.focalX !== null || form.focalY !== null" size="xs" variant="ghost" color="error" icon="i-lucide-trash-2" class="h-5 p-1" aria-label="Reset focal point" @click="resetFocalPoint" />
              </span>
            </div>
            <!-- Where it's used -->
            <div v-if="file.usage" class="mt-2 text-xs">
              <p v-if="!file.usage.items.length && !file.usage.settings.length" class="text-gray-400">Not used on any page.</p>
              <template v-else>
                <p class="font-medium text-gray-600 dark:text-gray-300">Used on</p>
                <ul class="mt-0.5 space-y-0.5">
                  <li v-for="item in file.usage.items" :key="item.id">
                    <NuxtLink :to="`/admin/content/${item.id}`" class="text-primary-600 dark:text-primary-400 hover:underline">{{ item.title }}</NuxtLink>
                    <span v-if="item.status !== 'published'" class="text-gray-400"> ({{ item.status }})</span>
                  </li>
                  <li v-if="file.usage.settings.length" class="text-gray-500">Site settings ({{ file.usage.settings.join(', ') }})</li>
                </ul>
              </template>
            </div>
            <!-- EXIF data -->
            <p v-if="loading && isImage(file.mimeType) && !detailExif" class="text-gray-400 text-xs mt-2 italic">Loading details…</p>
            <div v-if="detailExif" class="mt-2 text-xs text-gray-500 dark:text-gray-400 bg-gray-50 dark:bg-gray-800/50 px-2.5 py-1.5 rounded border border-gray-100 dark:border-gray-800 space-y-0.5">
              <p v-if="detailExif.make || detailExif.model" class="font-medium text-gray-600 dark:text-gray-300">
                {{ [detailExif.make, detailExif.model].filter(Boolean).join(' ') }}
              </p>
              <div class="flex flex-wrap gap-x-3 gap-y-0.5">
                <span v-if="detailExif.fNumber">ƒ/{{ detailExif.fNumber }}</span>
                <span v-if="detailExif.exposureTime">{{ detailExif.exposureTime }}s</span>
                <span v-if="detailExif.iso">ISO {{ detailExif.iso }}</span>
                <span v-if="detailExif.focalLength">{{ detailExif.focalLength }}mm</span>
              </div>
              <p v-if="detailExif.dateTimeOriginal" class="text-gray-400">{{ detailExif.dateTimeOriginal?.replace('T', ' ') }}</p>
            </div>
          </div>
        </div>

        <UFormField label="Title / file name">
          <UInput
            :model-value="form.originalName"
            :disabled="!canEdit"
            class="w-full"
            placeholder="File name…"
            @update:model-value="(v) => (form = { ...form, originalName: String(v) })"
          />
        </UFormField>

        <UFormField label="Alt text" hint="Describes the image for screen readers and SEO. Updates featured images automatically; images already embedded inside existing pages keep their own copy.">
          <div class="flex gap-2">
            <UInput
              :model-value="form.altText"
              :disabled="!canEdit"
              class="flex-1"
              placeholder="A descriptive alt text…"
              @update:model-value="(v) => (form = { ...form, altText: String(v) })"
            />
            <UButton
              v-if="canEdit && file?.mimeType?.startsWith('image/')"
              size="sm"
              variant="ghost"
              icon="i-lucide-sparkles"
              :loading="aiLoading"
              title="Generate alt text with AI"
              @click="emit('generate-alt-text')"
            />
          </div>
        </UFormField>

        <UFormField label="Caption">
          <UInput
            :model-value="form.caption"
            :disabled="!canEdit"
            class="w-full"
            placeholder="Optional caption shown below the image…"
            @update:model-value="(v) => (form = { ...form, caption: String(v) })"
          />
        </UFormField>

        <UFormField label="Folder">
          <USelect
            :model-value="form.folderId"
            :items="folderOptions"
            :disabled="!canEdit"
            value-key="value"
            class="w-full"
            @update:model-value="(v) => (form = { ...form, folderId: v as string | null })"
          />
        </UFormField>
      </div>
    </template>

    <template #footer>
      <div class="flex justify-between w-full">
        <UButton
          v-if="canDelete"
          color="error"
          variant="ghost"
          icon="i-lucide-trash-2"
          :loading="deleting"
          @click="emit('delete')"
        >
          Delete file
        </UButton>
        <span v-else />
        <div class="flex gap-2">
          <UButton variant="ghost" @click="open = false">{{ canEdit ? 'Cancel' : 'Close' }}</UButton>
          <UButton v-if="canEdit" :loading="saving" @click="emit('save')">Save</UButton>
        </div>
      </div>
    </template>
  </UModal>
</template>

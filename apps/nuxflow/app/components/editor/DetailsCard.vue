<script setup lang="ts">
// An item's excerpt and featured image (with its alt text and focal point, featured-image.ts).
import { featuredImagePosition } from '#shared/lib/featured-image'

const props = defineProps<{
  /** "Post", "Event", a site's own "Property". */
  typeSingular: string
  disabled?: boolean
}>()

const excerpt = defineModel<string>('excerpt', { required: true })
const image = defineModel<string>('image', { required: true })
const alt = defineModel<string>('alt', { required: true })
const focalX = defineModel<number | null>('focalX', { required: true })
const focalY = defineModel<number | null>('focalY', { required: true })

const showImagePicker = ref(false)

// Picking a featured image brings its alt text and focal point from the media library.
function pickImage(f: { url: string, altText?: string, focalX?: number | null, focalY?: number | null }) {
  image.value = f.url
  alt.value = f.altText ?? ''
  const both = typeof f.focalX === 'number' && typeof f.focalY === 'number'
  focalX.value = both ? f.focalX! : null
  focalY.value = both ? f.focalY! : null
  showImagePicker.value = false
}

// A typed address isn't a library image: its old alt text and focal point don't apply.
function onImageTyped() {
  alt.value = ''
  focalX.value = null
  focalY.value = null
}

function resetFocus() {
  focalX.value = null
  focalY.value = null
}

const position = computed(() => featuredImagePosition({ alt: '', focalX: focalX.value, focalY: focalY.value }) ?? '50% 50%')

// Click the picture to choose the point that stays in view when it's cropped.
function setFocus(ev: MouseEvent) {
  if (props.disabled) return
  const box = (ev.currentTarget as HTMLElement).getBoundingClientRect()
  focalX.value = Math.round(Math.min(100, Math.max(0, ((ev.clientX - box.left) / box.width) * 100)))
  focalY.value = Math.round(Math.min(100, Math.max(0, ((ev.clientY - box.top) / box.height) * 100)))
}
</script>

<template>
  <UCard class="text-sm">
    <p class="font-medium mb-3">{{ typeSingular }} details</p>
    <div class="space-y-3">
      <UFormField label="Excerpt" class="text-xs">
        <UTextarea
          v-model="excerpt"
          placeholder="Brief summary shown in listings and RSS…"
          :rows="3"
          :disabled="disabled"
          class="text-sm w-full"
        />
      </UFormField>
      <UFormField label="Featured image" class="text-xs">
        <div class="flex gap-2">
          <UInput
            v-model="image"
            placeholder="https://…"
            :disabled="disabled"
            class="text-sm flex-1"
            @update:model-value="onImageTyped"
          />
          <UButton v-if="!disabled" variant="outline" size="sm" icon="i-lucide-image" aria-label="Choose featured image" @click="showImagePicker = true" />
        </div>
        <template v-if="image">
          <div class="relative mt-2" :class="disabled ? '' : 'cursor-crosshair'" data-testid="featured-focal" @click="setFocus">
            <img
              :src="image"
              alt="Featured image preview"
              class="w-full h-32 object-cover rounded-lg border border-gray-200 dark:border-gray-700"
              :style="{ objectPosition: position }"
            >
            <span
              v-if="focalX !== null && focalY !== null"
              class="absolute w-4 h-4 -ml-2 -mt-2 rounded-full border-2 border-white bg-primary-500/80 shadow pointer-events-none"
              :style="{ left: `${focalX}%`, top: `${focalY}%` }"
            />
          </div>
          <p v-if="!disabled" class="text-[11px] text-gray-500 mt-1">
            Click the picture to choose what stays in view when it's cropped.
            <button v-if="focalX !== null" type="button" class="text-primary-500 hover:underline" @click="resetFocus">Use the middle</button>
          </p>
          <UInput
            v-model="alt"
            placeholder="Describe the picture (alt text)"
            aria-label="Featured image alt text"
            :disabled="disabled"
            class="text-sm w-full mt-2"
          />
        </template>
      </UFormField>
    </div>

    <UModal v-model:open="showImagePicker" title="Select featured image">
      <template #body>
        <EditorMediaPicker @select="pickImage" />
      </template>
    </UModal>
  </UCard>
</template>

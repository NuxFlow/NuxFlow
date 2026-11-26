<script setup lang="ts">
import { computed, ref } from 'vue'
import type { SpacingValue } from '../types'
import NuxLightbox from './NuxLightbox.vue'
import NuxImage from './NuxImage.vue'
import { spacingToCss } from '../utils/spacing'
import { normalizeImageValue, type ImageFieldValue } from '../utils/json'
import { safeHref } from '../utils/sanitize-html'
import { newTabAttrs } from '../utils/links'

const props = withDefaults(defineProps<{
  // Accepts either shape: a bare URL string (every block prop stored before the media
  // picker carried real dimensions — see normalizeImageValue()) or {url,width,height}
  // (written by the picker from here on).
  src?: string | ImageFieldValue
  alt?: string
  caption?: string
  width?: 'full' | 'lg' | 'md' | 'sm'
  align?: 'left' | 'center' | 'right'
  rounded?: boolean
  /** 'original' shows the whole image; any other shape crops it around the focal point. */
  aspect?: 'original' | '16/9' | '4/3' | '1/1' | '3/4'
  focalX?: number | null
  focalY?: number | null
  lightbox?: boolean
  /** Where clicking the image goes (ignored while the lightbox is on). */
  linkUrl?: string
  linkNewTab?: boolean
  padding?: SpacingValue
}>(), {
  src: '',
  alt: '',
  caption: '',
  width: 'full',
  align: 'center',
  rounded: false,
  aspect: 'original',
  focalX: null,
  focalY: null,
  lightbox: false,
  linkUrl: '',
  linkNewTab: false,
  padding: undefined,
})

const widthClass = computed(() => ({
  full: 'w-full',
  lg: 'w-full max-w-5xl',
  md: 'w-full max-w-3xl',
  sm: 'w-full max-w-lg',
}[props.width ?? 'full']))

const displayMaxWidth = computed(() => ({
  full: 1600,
  lg: 1024,
  md: 768,
  sm: 512,
}[props.width ?? 'full']))

const imageSizes = computed(() => {
  if (props.width === 'full') return '100vw'
  const px = displayMaxWidth.value
  return `(max-width: ${px}px) 100vw, ${px}px`
})

const wrapClass = computed(() => ({
  left: 'mr-auto',
  center: 'mx-auto',
  right: 'ml-auto',
}[props.align ?? 'center']))

const containerStyle = computed(() => ({ padding: spacingToCss(props.padding, '16px 24px') }))

const image = computed(() => normalizeImageValue(props.src))

// The block's own focal point when set, else the one set on the image in the media library.
const focus = computed(() => `${props.focalX ?? image.value.focalX ?? 50}% ${props.focalY ?? image.value.focalY ?? 50}%`)
const cropped = computed(() => props.aspect && props.aspect !== 'original')

const lightboxOpen = ref(false)
// A link only when the lightbox isn't using the click.
const href = computed(() => (!props.lightbox && props.linkUrl?.trim() ? safeHref(props.linkUrl) : ''))

function handleClick() {
  if (props.lightbox && image.value.url) lightboxOpen.value = true
}
</script>

<template>
  <div class="canvas-image" :style="containerStyle">
    <figure :class="[widthClass, wrapClass]">
      <component :is="href ? 'a' : 'div'" v-if="image.url" :href="href || undefined" v-bind="href ? newTabAttrs(linkNewTab) : {}" class="block">
      <NuxImage
        :src="image.url"
        :alt="alt"
        :width="image.width"
        :height="image.height"
        :max-width="displayMaxWidth"
        :sizes="imageSizes"
        class="w-full"
        :class="[{ 'rounded-xl': rounded, 'object-cover': cropped }, lightbox ? 'cursor-zoom-in' : '']"
        :style="{ objectPosition: focus, ...(cropped ? { aspectRatio: aspect } : {}) }"
        @click="handleClick"
      />
      </component>
      <div
        v-else
        class="w-full aspect-video bg-gray-100 dark:bg-gray-800 flex items-center justify-center rounded-lg"
        :class="{ 'rounded-xl': rounded }"
      >
        <span class="text-gray-400 text-sm">No image selected</span>
      </div>
      <figcaption v-if="caption" class="mt-2 text-sm text-gray-500 text-center">{{ caption }}</figcaption>
    </figure>

    <NuxLightbox
      v-if="lightboxOpen && image.url"
      :images="[{ url: image.url, alt, caption: caption || undefined }]"
      :initial-index="0"
      @close="lightboxOpen = false"
    />
  </div>
</template>

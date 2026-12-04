<script setup lang="ts">
// Shared image-rendering component for every Canvas block and public page that renders a
// media URL. Two jobs: (1) always emit explicit width/height so the browser reserves
// layout space before the image loads (fixes CLS at CanvasBlockImage.vue, the one place
// left with no CSS aspect-ratio wrapper already reserving that space); (2) when the
// current site has opted into Cloudflare Image Transformations (see
// server/api/public/site.get.ts's `imageTransformsEnabled`), resize/re-encode through
// Cloudflare's `/cdn-cgi/image/...` endpoint instead of serving the original file.
//
// Deliberately NOT built on @nuxt/image — see nuxt.config.ts's `image` comment for why
// its provider system can't resolve a per-request origin, which this multi-tenant,
// multi-custom-domain app needs. Cloudflare's transform URL format is simple enough to
// build directly: `${origin}/cdn-cgi/image/<params>/<source>`, where `origin` is
// whatever domain is actually serving *this* request (useRequestURL(), isomorphic).
import { computed, inject, ref } from 'vue'
import { imageTransformsEnabledKey, imageVariantsMapKey } from '../utils/image-transforms'

// Ambient declaration only — mirrors CanvasBlockFooter.vue's identical pattern. This
// package isn't itself a Nuxt app; useRequestURL() is a real Nuxt auto-import supplied
// by whichever host app (apps/nuxflow) actually renders this component.
declare const useRequestURL: () => URL

const CF_TRANSFORM_WIDTHS = [400, 800, 1200, 1600] as const

const props = withDefaults(defineProps<{
  src?: string
  alt?: string
  width?: number
  height?: number
  /** Cap the requested transform / srcset width (e.g. a narrow block container) while keeping intrinsic width/height for aspect ratio. */
  maxWidth?: number
  /** Responsive sizes attribute when srcset is emitted. */
  sizes?: string
  /** Optional explicit pre-generated variants map (`{ "400": url, "960": url, ... }`). */
  variants?: Record<string, string> | null
  /** Cloudflare 'fit' param — only applied when both width and height are set. */
  fit?: 'cover' | 'contain' | 'scale-down' | 'crop' | 'pad'
  quality?: number
  loading?: 'lazy' | 'eager'
  /**
   * The point to keep in view when the image is cropped, as CSS object-position ("30% 70%").
   * Applied to the <img> and, when Cloudflare resizes a `fit="cover"` crop, as its gravity,
   * so the server-side crop keeps the same point.
   */
  focus?: string | null
}>(), {
  src: '',
  alt: '',
  width: undefined,
  height: undefined,
  maxWidth: undefined,
  sizes: undefined,
  variants: null,
  fit: undefined,
  quality: 85,
  loading: 'lazy',
  focus: null,
})

/** "30% 70%" → Cloudflare's gravity "0.3x0.7"; null for anything else. */
const gravity = computed(() => {
  const m = /^(\d{1,3})% (\d{1,3})%$/.exec(props.focus ?? '')
  if (!m) return null
  const x = Math.min(100, Number(m[1])) / 100
  const y = Math.min(100, Number(m[2])) / 100
  return `${x}x${y}`
})

const enabled = inject(imageTransformsEnabledKey, ref(false))
const variantsMap = inject(imageVariantsMapKey, ref<Record<string, Record<string, string>>>({}))

// SVGs aren't resized by Cloudflare Image Transformations (vector, no benefit) and a
// relative/empty src has nothing to build a transform URL against.
const isTransformable = computed(() =>
  Boolean(props.src) && !props.src.toLowerCase().endsWith('.svg') && !props.src.startsWith('data:'),
)

const resolvedVariants = computed<Record<string, string> | null>(() => {
  if (props.variants && Object.keys(props.variants).length > 0) return props.variants
  if (!props.src) return null
  const fromMap = variantsMap.value[props.src]
  return fromMap && Object.keys(fromMap).length > 0 ? fromMap : null
})

function requestOrigin(): string {
  try {
    return useRequestURL().origin
  }
  catch {
    // useRequestURL() throws outside a live Nuxt request context (e.g. this package's
    // own isolated unit tests) — fall back to the untransformed URL rather than crash.
    return ''
  }
}

const effectiveMaxWidth = computed(() => {
  if (props.width && props.maxWidth) return Math.min(props.width, props.maxWidth)
  return props.maxWidth ?? props.width
})

const transformedSrc = computed(() => {
  if (!isTransformable.value) return props.src

  if (enabled.value) {
    const origin = requestOrigin()
    if (!origin) return props.src
    const params: string[] = ['format=auto', `quality=${props.quality}`]
    const w = effectiveMaxWidth.value
    if (w) params.push(`width=${w}`)
    if (props.height && (!props.maxWidth || !props.width || props.maxWidth >= props.width)) {
      params.push(`height=${props.height}`)
    }
    if (w && props.height && props.fit && (!props.maxWidth || !props.width || props.maxWidth >= props.width)) {
      params.push(`fit=${props.fit}`)
      if (gravity.value && (props.fit === 'cover' || props.fit === 'crop')) params.push(`gravity=${gravity.value}`)
    }
    return `${origin}/cdn-cgi/image/${params.join(',')}/${props.src}`
  }

  const vars = resolvedVariants.value
  if (vars) {
    const widths = Object.keys(vars)
      .map(Number)
      .filter(n => Number.isFinite(n) && n > 0 && Boolean(vars[String(n)]))
      .sort((a, b) => a - b)
    if (widths.length > 0) {
      const cap = effectiveMaxWidth.value
      const pick = cap
        ? (widths.find(w => w >= cap) ?? widths[widths.length - 1]!)
        : widths[widths.length - 1]!
      return vars[String(pick)]!
    }
  }

  return props.src
})

const srcset = computed(() => {
  if (!isTransformable.value) return undefined

  if (enabled.value) {
    // Keep exact width+height+fit crops on single src so aspect ratio is never distorted.
    if (props.height && props.fit) return undefined
    const origin = requestOrigin()
    if (!origin) return undefined
    const cap = effectiveMaxWidth.value ?? 1600
    const widths = CF_TRANSFORM_WIDTHS.filter(w => w <= cap)
    if (widths.length < 2) return undefined
    return widths
      .map(w => `${origin}/cdn-cgi/image/format=auto,quality=${props.quality},width=${w}/${props.src} ${w}w`)
      .join(', ')
  }

  const vars = resolvedVariants.value
  if (vars) {
    const entries = Object.keys(vars)
      .map(Number)
      .filter(n => Number.isFinite(n) && n > 0 && Boolean(vars[String(n)]))
      .sort((a, b) => a - b)
      .map(w => `${vars[String(w)]!} ${w}w`)
    if (entries.length === 0) return undefined
    const maxVar = Math.max(...Object.keys(vars).map(Number).filter(n => Number.isFinite(n)))
    if (props.width && props.width > maxVar) {
      entries.push(`${props.src} ${props.width}w`)
    }
    return entries.join(', ')
  }

  return undefined
})

const sizesAttr = computed(() => {
  if (!srcset.value) return undefined
  if (props.sizes) return props.sizes
  const cap = effectiveMaxWidth.value
  return cap ? `(max-width: ${cap}px) 100vw, ${cap}px` : '100vw'
})
</script>

<template>
  <img
    :src="transformedSrc"
    :srcset="srcset"
    :sizes="sizesAttr"
    :alt="alt"
    :width="width"
    :height="height"
    :loading="loading"
    :style="focus ? { objectPosition: focus } : undefined"
    decoding="async"
  >
</template>

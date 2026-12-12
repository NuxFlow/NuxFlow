<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import UIcon from '@nuxt/ui/components/Icon.vue'
import NuxImage from './NuxImage.vue'

interface LightboxImage {
  url: string
  alt?: string
  caption?: string
}

// Full-viewport display (max-w-[90vw] max-h-[90vh]) — capping the transform request
// width means a multi-megapixel original photo isn't served at full resolution just to
// be shown at, at most, a typical viewport's width.
const LIGHTBOX_MAX_WIDTH = 1920

const props = defineProps<{
  images: LightboxImage[]
  initialIndex?: number
  /** When set (a gallery with downloads on), shows a Download button for the current image. */
  downloadUrl?: (index: number) => string
  /** Client proofing: whether a photo is in this visitor's favourites; shows a heart. */
  isPicked?: (index: number) => boolean
}>()

const emit = defineEmits<{ close: []; togglePick: [index: number] }>()

const current = ref(props.initialIndex ?? 0)

function prev() {
  current.value = (current.value - 1 + props.images.length) % props.images.length
}

function next() {
  current.value = (current.value + 1) % props.images.length
}

// ── Dialog semantics: focus trap + focus restore ────────────────────────────
// The lightbox is toggled via `v-if` in CanvasBlockImage.vue/CanvasBlockGallery.vue,
// so mount/unmount here line up exactly with open/close — capturing the trigger
// element on mount and restoring it on unmount is sufficient, no separate
// close-transition to account for.

const containerRef = ref<HTMLElement | null>(null)
const closeBtnRef = ref<HTMLButtonElement | null>(null)
let previouslyFocused: HTMLElement | null = null

function getFocusable(): HTMLElement[] {
  if (!containerRef.value) return []
  return Array.from(containerRef.value.querySelectorAll<HTMLElement>('button, a[href]'))
}

/** Cycles Tab/Shift+Tab between this dialog's own controls (close/download/prev/next)
 * instead of letting focus escape into the page behind it. */
function trapTab(e: KeyboardEvent) {
  const focusable = getFocusable()
  if (focusable.length === 0) return
  const first = focusable[0]!
  const last = focusable[focusable.length - 1]!
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault()
    last.focus()
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault()
    first.focus()
  }
}

// ── Swipe (phones) ─────────────────────────────────────────────────────────
// A mostly-horizontal swipe of at least SWIPE_MIN_PX changes image; anything else
// (a vertical scroll attempt, a tap) is ignored.
const SWIPE_MIN_PX = 40
let touchStart: { x: number; y: number } | null = null

function onTouchStart(e: TouchEvent) {
  const t = e.touches[0]
  touchStart = e.touches.length === 1 && t ? { x: t.clientX, y: t.clientY } : null
}

function onTouchEnd(e: TouchEvent) {
  const t = e.changedTouches[0]
  if (!touchStart || !t || props.images.length < 2) return
  const dx = t.clientX - touchStart.x
  const dy = t.clientY - touchStart.y
  touchStart = null
  if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(dy) * 1.5) return
  if (dx < 0) next()
  else prev()
}

function handleKey(e: KeyboardEvent) {
  if (e.key === 'Escape') emit('close')
  if (e.key === 'ArrowLeft') prev()
  if (e.key === 'ArrowRight') next()
  if (e.key === 'Tab') trapTab(e)
}

onMounted(() => {
  previouslyFocused = document.activeElement as HTMLElement | null
  document.addEventListener('keydown', handleKey)
  document.body.style.overflow = 'hidden'
  closeBtnRef.value?.focus()
})

onUnmounted(() => {
  document.removeEventListener('keydown', handleKey)
  document.body.style.overflow = ''
  // preventScroll: giving focus back to the thumbnail mustn't jump the page (QA GAP-012).
  previouslyFocused?.focus({ preventScroll: true })
})
</script>

<template>
  <div
    ref="containerRef"
    role="dialog"
    aria-modal="true"
    aria-label="Image lightbox"
    class="fixed inset-0 z-[9999] flex items-center justify-center bg-black/92"
    @click.self="$emit('close')"
    @touchstart.passive="onTouchStart"
    @touchend="onTouchEnd"
  >
    <!-- Close -->
    <button
      ref="closeBtnRef"
      type="button"
      class="absolute top-4 right-4 p-2 rounded-full text-white/70 hover:text-white hover:bg-white/10 transition-colors"
      aria-label="Close lightbox"
      @click="$emit('close')"
    >
      <UIcon name="i-lucide-x" mode="svg" class="w-7 h-7 block" />
    </button>

    <!-- Download -->
    <a
      v-if="downloadUrl"
      :href="downloadUrl(current)"
      download
      class="nux-lightbox-download absolute top-4 right-16 p-2 rounded-full text-white/70 hover:text-white hover:bg-white/10 transition-colors"
      aria-label="Download this photo"
      title="Download this photo"
    >
      <UIcon name="i-lucide-download" mode="svg" class="w-6 h-6 block" />
    </a>

    <!-- Favourite (client proofing) -->
    <button
      v-if="isPicked"
      type="button"
      class="nux-lightbox-pick absolute top-4 p-2 rounded-full text-white/80 hover:text-white hover:bg-white/10 transition-colors"
      :class="downloadUrl ? 'right-28' : 'right-16'"
      :aria-pressed="isPicked(current)"
      :aria-label="isPicked(current) ? 'Remove this photo from your favourites' : 'Add this photo to your favourites'"
      @click="emit('togglePick', current)"
    >
      <svg viewBox="0 0 24 24" class="w-6 h-6 block" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" :fill="isPicked(current) ? '#f43f5e' : 'none'" :class="isPicked(current) ? 'text-rose-500' : ''" aria-hidden="true"><path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7Z" /></svg>
    </button>

    <!-- Prev -->
    <button
      v-if="images.length > 1"
      type="button"
      class="absolute left-4 top-1/2 -translate-y-1/2 p-2 rounded-full text-white/70 hover:text-white hover:bg-white/10 transition-colors"
      aria-label="Previous image"
      @click="prev"
    >
      <UIcon name="i-lucide-chevron-left" mode="svg" class="w-8 h-8 block" />
    </button>

    <!-- Image -->
    <NuxImage
      :key="current"
      :src="images[current]?.url ?? ''"
      :alt="images[current]?.alt || ''"
      :width="LIGHTBOX_MAX_WIDTH"
      loading="eager"
      class="max-w-[90vw] object-contain select-none drop-shadow-2xl"
      :class="images[current]?.caption ? 'max-h-[80vh] -translate-y-4' : 'max-h-[90vh]'"
    />

    <!-- Next -->
    <button
      v-if="images.length > 1"
      type="button"
      class="absolute right-4 top-1/2 -translate-y-1/2 p-2 rounded-full text-white/70 hover:text-white hover:bg-white/10 transition-colors"
      aria-label="Next image"
      @click="next"
    >
      <UIcon name="i-lucide-chevron-right" mode="svg" class="w-8 h-8 block" />
    </button>

    <!-- Caption -->
    <p
      v-if="images[current]?.caption"
      class="nux-lightbox-caption absolute bottom-11 inset-x-0 mx-auto max-w-2xl px-6 text-center text-sm text-white/85 select-none"
    >
      {{ images[current]?.caption }}
    </p>

    <!-- Counter -->
    <div v-if="images.length > 1" class="absolute bottom-4 left-1/2 -translate-x-1/2 text-white/50 text-sm select-none tabular-nums">
      {{ current + 1 }} / {{ images.length }}
    </div>
  </div>
</template>

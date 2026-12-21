import { onMounted, ref } from 'vue'
import type { FrameViewport } from './CanvasFrame.vue'

const VIEWPORT_KEY = 'nuxflow:canvas-viewport'

export const FRAME_VIEWPORTS: Array<{ id: FrameViewport; label: string; path: string }> = [
  { id: 'fit', label: 'Fit to editor', path: 'M4 6h16M4 12h16M4 18h16' },
  { id: 'desktop', label: 'Desktop (1280px)', path: 'M3 5h18v11H3zM8 20h8M12 16v4' },
  { id: 'tablet', label: 'Tablet (768px)', path: 'M6 3h12v18H6zM11 18h2' },
  { id: 'phone', label: 'Phone (390px)', path: 'M8 3h8v18H8zM11.5 18h1' },
]

/**
 * The page at a screen width, scaled down to the editor column — 'desktop' by default, so a
 * page looks as it does live (and opening the settings panel only rescales it, rather than
 * reflowing it into a phone layout). 'fit' uses the column's own width. Remembered per browser.
 */
export function useFrameViewport() {
  const viewport = ref<FrameViewport>('desktop')

  onMounted(() => {
    try {
      const saved = localStorage.getItem(VIEWPORT_KEY)
      if (saved && FRAME_VIEWPORTS.some(v => v.id === saved)) viewport.value = saved as FrameViewport
    }
    catch { /* storage unavailable */ }
  })

  function setViewport(id: FrameViewport) {
    viewport.value = id
    try { localStorage.setItem(VIEWPORT_KEY, id) }
    catch { /* storage unavailable */ }
  }

  return { viewport, setViewport }
}

import { onMounted, ref, watch, type Ref } from 'vue'
import { useCanvasHost, type CanvasLoadedData, type CanvasLoadOptions } from '../host'

/**
 * A data block's content (posts, events, products…), loaded through the host so it's part of
 * the server-rendered page — search engines and visitors without JavaScript see it, and the
 * page doesn't jump when it arrives. Reloads when `key` changes; only the latest answer is
 * kept. A host without `blockData` (tests) gets a browser-only fallback with the same shape.
 * Call it synchronously in setup.
 */
export function useBlockData<T>(key: () => string, load: () => Promise<T>, opts: CanvasLoadOptions = {}): CanvasLoadedData<T> {
  const host = useCanvasHost()
  if (host.blockData) return host.blockData(key, load, opts)

  const data = ref<T>() as Ref<T | undefined>
  const pending = ref(true)
  const error = ref<unknown>(null)
  let latest = 0
  async function refresh() {
    const mine = ++latest
    pending.value = true
    error.value = null
    try {
      const result = await load()
      if (mine === latest) data.value = result
    }
    catch (err) {
      if (mine === latest) error.value = err
    }
    finally {
      if (mine === latest) pending.value = false
    }
  }
  onMounted(refresh)
  watch(key, () => { void refresh() })
  return { data, pending, error, refresh }
}

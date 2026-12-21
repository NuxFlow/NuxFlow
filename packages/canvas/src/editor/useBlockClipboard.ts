import { onMounted, ref, type Ref } from 'vue'
import type { CanvasBlockData } from '../types'

const CLIPBOARD_KEY = 'nuxflow:canvas-clipboard'

interface BlockClipboardOptions {
  selectedId: Ref<string | null>
  selectedBlock: Ref<CanvasBlockData | null>
  flushPendingProps: () => void
  insertBlockClone: (block: CanvasBlockData, afterId: string | null) => void
}

/**
 * Copying a block and pasting it (Ctrl/Cmd+C and V, or the Paste button). Kept in
 * sessionStorage as well, so a block copied on one page can be pasted on another in the
 * same tab.
 */
export function useBlockClipboard(opts: BlockClipboardOptions) {
  const copiedBlock = ref<CanvasBlockData | null>(null)

  function readClipboardBlock(): CanvasBlockData | null {
    if (copiedBlock.value) return copiedBlock.value
    try {
      const raw = sessionStorage.getItem(CLIPBOARD_KEY)
      if (!raw) return null
      const parsed = JSON.parse(raw) as { __nuxflowBlock?: number; block?: CanvasBlockData }
      if (parsed?.__nuxflowBlock === 1 && parsed.block && typeof parsed.block.type === 'string') {
        copiedBlock.value = parsed.block
        return parsed.block
      }
    }
    catch { /* storage unavailable or malformed */ }
    return null
  }

  function copySelectedBlock() {
    if (!opts.selectedBlock.value) return
    opts.flushPendingProps()
    const snap = JSON.parse(JSON.stringify(opts.selectedBlock.value)) as CanvasBlockData
    copiedBlock.value = snap
    try {
      sessionStorage.setItem(CLIPBOARD_KEY, JSON.stringify({ __nuxflowBlock: 1, block: snap }))
    }
    catch { /* storage unavailable */ }
  }

  function pasteBlock() {
    const block = readClipboardBlock()
    if (!block) return
    opts.insertBlockClone(block, opts.selectedId.value)
  }

  onMounted(() => { readClipboardBlock() })

  return { copiedBlock, readClipboardBlock, copySelectedBlock, pasteBlock }
}

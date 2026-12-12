import { reactive } from 'vue'
import type { CanvasBlockData } from '../types'
import type { CanvasHost } from '../host'

/**
 * The editor's copy of the site's global blocks, shared by every `canvas-global` preview
 * on the page and the "Edit global block" dialog, so a save shows on every copy at once.
 */
export interface GlobalTemplateEntry {
  name: string
  blocks: CanvasBlockData[]
}

export const globalTemplates = reactive(new Map<string, GlobalTemplateEntry>())

let pending: Promise<void> | null = null
let loaded = false

/** Loads the global blocks once per editor session (`force` reloads). Never throws. */
export function loadGlobalTemplates(host: Pick<CanvasHost, 'listTemplates'>, force = false): Promise<void> {
  if (!host.listTemplates) return Promise.resolve()
  if (loaded && !force) return Promise.resolve()
  if (pending && !force) return pending
  pending = host.listTemplates('global')
    .then((list) => {
      for (const t of list) {
        globalTemplates.set(t.id, { name: t.name, blocks: t.blocks as unknown as CanvasBlockData[] })
      }
      loaded = true
    })
    .catch(() => { /* the preview falls back to its placeholder */ })
    .finally(() => { pending = null })
  return pending
}

export function setGlobalTemplate(id: string, entry: GlobalTemplateEntry): void {
  globalTemplates.set(id, entry)
}

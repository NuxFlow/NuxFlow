import { ref, type Ref } from 'vue'
import type { CanvasBlockData, CanvasContent } from '../types'
import { useCanvasHost, type CanvasTemplateRecord } from '../host'
import { setGlobalTemplate } from './globalTemplates'

interface CanvasTemplatesOptions {
  canvas: Ref<CanvasContent>
  selectedId: Ref<string | null>
  selectedBlock: Ref<CanvasBlockData | null>
  selectBlock: (id: string | null) => void
  replaceContent: (content: CanvasContent) => void
  insertBlockClone: (block: CanvasBlockData, afterId?: string | null) => void
  updateBlockProp: (id: string, key: string, value: unknown) => void
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}

/** The page's blocks with the block `id` swapped for `replacement`, at any depth. */
function replaceBlock(list: CanvasBlockData[], id: string, replacement: CanvasBlockData): CanvasBlockData[] {
  return list.map((b) => {
    if (b.id === id) return replacement
    if (b.children) {
      return { ...b, children: Object.fromEntries(Object.entries(b.children).map(([k, v]) => [k, replaceBlock(v, id, replacement)])) }
    }
    return b
  })
}

/**
 * Saved sections, global blocks and page templates, through CanvasHost (the app stores
 * them). A global block is one block shown on many pages; editing it changes every page.
 */
export function useCanvasTemplates(opts: CanvasTemplatesOptions) {
  const canvasHost = useCanvasHost()
  const { canvas } = opts

  // ── Page templates ────────────────────────────────────────────────────────
  const showTemplatesModal = ref(false)
  const pageTemplates = ref<CanvasTemplateRecord[]>([])
  const templatesLoading = ref(false)
  const newPageTemplateName = ref('')
  const templateNotice = ref('')

  async function openTemplatesModal() {
    showTemplatesModal.value = true
    templateNotice.value = ''
    if (!canvasHost.listTemplates) return
    templatesLoading.value = true
    try {
      pageTemplates.value = await canvasHost.listTemplates('page_template')
    }
    catch {
      pageTemplates.value = []
    }
    finally {
      templatesLoading.value = false
    }
  }

  async function saveCurrentAsPageTemplate() {
    const name = newPageTemplateName.value.trim()
    if (!name || !canvas.value.blocks.length || !canvasHost.saveTemplate) return
    try {
      const saved = await canvasHost.saveTemplate({
        name,
        kind: 'page_template',
        blocks: cloneJson(canvas.value.blocks) as unknown as Array<Record<string, unknown>>,
      })
      pageTemplates.value = [saved, ...pageTemplates.value]
      newPageTemplateName.value = ''
      templateNotice.value = `Saved page template "${saved.name}".`
    }
    catch { /* ignore */ }
  }

  function applyPageTemplate(tpl: CanvasTemplateRecord, mode: 'replace' | 'append') {
    const cloned = cloneJson(tpl.blocks) as unknown as CanvasBlockData[]
    const withFreshIds = (list: CanvasBlockData[]): CanvasBlockData[] => list.map(b => ({
      ...b,
      id: crypto.randomUUID(),
      ...(b.children
        ? { children: Object.fromEntries(Object.entries(b.children).map(([k, v]) => [k, withFreshIds(v)])) }
        : {}),
    }))
    const fresh = withFreshIds(cloned)
    if (mode === 'replace') {
      opts.replaceContent({ type: 'canvas', blocks: fresh })
    }
    else {
      opts.replaceContent({ type: 'canvas', blocks: [...canvas.value.blocks, ...fresh] })
    }
    showTemplatesModal.value = false
  }

  async function deletePageTemplate(id: string) {
    if (!canvasHost.deleteTemplate) return
    try {
      await canvasHost.deleteTemplate(id)
      pageTemplates.value = pageTemplates.value.filter(t => t.id !== id)
    }
    catch { /* ignore */ }
  }

  // ── Sections and global blocks ────────────────────────────────────────────

  /** A saved section or global block picked in the block picker. */
  function insertTemplate(tpl: CanvasTemplateRecord) {
    if (tpl.kind === 'global') {
      const globalBlock: CanvasBlockData = {
        id: crypto.randomUUID(),
        type: 'canvas-global',
        props: { templateId: tpl.id, templateName: tpl.name },
      }
      opts.insertBlockClone(globalBlock, opts.selectedId.value)
    }
    else if (tpl.blocks.length > 0) {
      for (const raw of tpl.blocks) {
        opts.insertBlockClone(cloneJson(raw) as unknown as CanvasBlockData, opts.selectedId.value)
      }
    }
  }

  async function saveBlockAsTemplate(kind: 'section' | 'global', name: string) {
    const blk = opts.selectedBlock.value
    if (!blk || !canvasHost.saveTemplate) return
    try {
      const saved = await canvasHost.saveTemplate({
        name,
        kind,
        blocks: [cloneJson(blk) as unknown as Record<string, unknown>],
      })
      if (kind === 'global') {
        setGlobalTemplate(saved.id, { name: saved.name, blocks: saved.blocks as unknown as CanvasBlockData[] })
        // Replace the selected block on the canvas with a synced reference to the new global block.
        const reference: CanvasBlockData = {
          id: blk.id,
          type: 'canvas-global',
          props: { templateId: saved.id, templateName: saved.name },
        }
        opts.replaceContent({ type: 'canvas', blocks: replaceBlock(canvas.value.blocks, blk.id, reference) })
      }
    }
    catch { /* ignore */ }
  }

  /** A renamed global block: keep each copy's stored name in step (the preview reads the live one). */
  function onGlobalBlockSaved(entry: { id: string; name: string }) {
    const rename = (list: CanvasBlockData[]): void => {
      for (const b of list) {
        if (b.type === 'canvas-global' && b.props.templateId === entry.id && b.props.templateName !== entry.name) {
          opts.updateBlockProp(b.id, 'templateName', entry.name)
        }
        for (const slot of Object.values(b.children ?? {})) rename(slot)
      }
    }
    rename(canvas.value.blocks)
  }

  /** Turns the selected global block into an ordinary copy that only this page has. */
  async function detachGlobalBlock() {
    const blk = opts.selectedBlock.value
    if (!blk || blk.type !== 'canvas-global' || !canvasHost.listTemplates) return
    const tid = String(blk.props.templateId ?? '')
    if (!tid) return
    try {
      const globals = await canvasHost.listTemplates('global')
      const found = globals.find(g => g.id === tid)
      const replacement = found?.blocks?.[0] as unknown as CanvasBlockData | undefined
      if (!replacement) return
      const fresh = (b: CanvasBlockData): CanvasBlockData => ({
        ...cloneJson(b),
        id: crypto.randomUUID(),
        ...(b.children
          ? { children: Object.fromEntries(Object.entries(b.children).map(([k, v]) => [k, v.map(fresh)])) }
          : {}),
      })
      const detached = fresh(replacement)
      opts.replaceContent({ type: 'canvas', blocks: replaceBlock(canvas.value.blocks, blk.id, detached) })
      opts.selectBlock(detached.id)
    }
    catch { /* ignore */ }
  }

  return {
    canListTemplates: Boolean(canvasHost.listTemplates),
    showTemplatesModal, pageTemplates, templatesLoading, newPageTemplateName, templateNotice,
    openTemplatesModal, saveCurrentAsPageTemplate, applyPageTemplate, deletePageTemplate,
    insertTemplate, saveBlockAsTemplate, onGlobalBlockSaved, detachGlobalBlock,
  }
}

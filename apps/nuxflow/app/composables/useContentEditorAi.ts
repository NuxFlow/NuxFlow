import type { AiAssist } from '~/utils/content-editor-form'

/**
 * The content editor's AI state (AI suggests, a person approves — ai-provenance.ts).
 *
 * While a suggestion is on the canvas waiting for Keep/Discard nothing is saved — autosave
 * used to publish a generated draft on a live page before anyone had looked at it. A kept
 * suggestion is recorded with the next save (audit log: "AI-assisted"), so the history
 * shows the change was suggested by AI and approved by this person.
 */
export function useContentEditorAi() {
  const route = useRoute()
  const router = useRouter()

  const reviewing = ref(false)

  // "Open in the editor" from the admin AI helper: ?ai=<instruction> opens "Change this page"
  // with it filled in. Read once and dropped from the URL, so a reload doesn't ask again.
  const instruction = typeof route.query.ai === 'string' ? route.query.ai.slice(0, 2000) : null
  if (instruction && import.meta.client) {
    onMounted(() => {
      const query = { ...route.query }
      delete query.ai
      router.replace({ query })
    })
  }

  // A whole-page change that was kept (Canvas editor's AI button).
  const pending = ref<AiAssist | null>(null)
  // Smaller AI help applied in the editor (a reworded field, grammar fixes, SEO text) — sent
  // as aiAssist with the next save when there's no whole-page AI change waiting.
  const editorChanges = useEditorAiChanges()
  editorChanges.value = []

  /** What to send as `aiAssist` with the next save, if anything. */
  function forSave(): AiAssist | null {
    if (pending.value) return pending.value
    const changes = editorChanges.value
    if (!changes.length) return null
    return {
      kind: [...new Set(changes.map(c => c.kind))].join(',').slice(0, 40),
      instruction: '',
      summary: changes.map(c => c.summary).join('; ').slice(0, 2000),
    }
  }

  /** What a save is about to send: call before it, hand the result to `afterSave()`. */
  function snapshot() {
    return { pending: pending.value, changeCount: editorChanges.value.length }
  }

  /** After a successful save: forget what it recorded (anything added meanwhile stays). */
  function afterSave(sent: ReturnType<typeof snapshot>) {
    if (sent.pending) {
      if (pending.value === sent.pending) pending.value = null
    }
    else {
      editorChanges.value.splice(0, sent.changeCount)
    }
  }

  return { reviewing, instruction, pending, forSave, snapshot, afterSave }
}

export type ContentEditorAi = ReturnType<typeof useContentEditorAi>

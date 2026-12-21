import { computed, ref, watch } from 'vue'
import type { AiGenerateRequest, AiPageChange, AiPageEditResponse, CanvasContent } from '../types'

/**
 * A generated page lands on the canvas as a preview the editor reviews in place — the
 * canvas already renders real blocks, so there's no separate preview surface to keep in
 * sync. `review.before` is the page as it was before the first generation, so "Discard"
 * restores exactly that (even after edits to the draft) and "Regenerate" in append mode
 * replaces only the previously generated sections. Every apply/discard is a normal undoable
 * step (replaceContent) rather than a history-clearing reset().
 *
 * "Change this page" works the same way: the edits are made to `before` (never to a draft
 * already under review), and `edit` keeps what changed so the bar can list it and the
 * changed blocks can be outlined on the canvas.
 */
export interface AiReview {
  before: CanvasContent
  request?: AiGenerateRequest
  edit?: { instruction: string; summary: string; changes: AiPageChange[]; skipped: number }
}

export interface AiKeptInfo {
  kind: 'generate' | 'edit'
  instruction: string
  summary: string
}

interface CanvasAiReviewOptions {
  toJSON: () => CanvasContent
  replaceContent: (content: CanvasContent) => void
  /** A draft is (true) or is no longer (false) waiting for review. */
  onActive: (active: boolean) => void
  /** The person kept a draft. */
  onKept: (info: AiKeptInfo) => void
}

export function useCanvasAiReview(opts: CanvasAiReviewOptions) {
  const review = ref<AiReview | null>(null)
  const showChanges = ref(true)

  watch(() => review.value !== null, active => opts.onActive(active))

  // The page AI starts from: the page before any draft under review.
  const basePage = computed(() => review.value?.before ?? opts.toJSON())

  const changedIds = computed(() => new Set(
    (review.value?.edit?.changes ?? []).filter(c => c.kind !== 'removed').map(c => c.blockId),
  ))

  function onGenerated(content: CanvasContent, request: AiGenerateRequest) {
    const before = review.value?.before ?? opts.toJSON()
    opts.replaceContent(request.mode === 'append'
      ? { type: 'canvas', blocks: [...before.blocks, ...content.blocks] }
      : content)
    review.value = { before, request }
  }

  function onEdited(result: AiPageEditResponse, instruction: string) {
    const before = review.value?.before ?? opts.toJSON()
    opts.replaceContent(result.content)
    review.value = { before, edit: { instruction, summary: result.summary, changes: result.changes, skipped: result.skipped } }
    showChanges.value = true
  }

  function keep() {
    const current = review.value
    review.value = null
    if (!current) return
    opts.onKept(current.edit
      ? { kind: 'edit', instruction: current.edit.instruction, summary: current.edit.summary }
      : { kind: 'generate', instruction: current.request?.description ?? '', summary: '' })
  }

  function discard() {
    if (review.value) opts.replaceContent(review.value.before)
    review.value = null
  }

  /** A different document was loaded (e.g. a revision restored): a draft under review belonged to the old one. */
  function forget() {
    review.value = null
  }

  return { review, showChanges, basePage, changedIds, onGenerated, onEdited, keep, discard, forget }
}

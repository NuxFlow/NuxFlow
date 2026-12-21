import { describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import { useCanvasAiReview, type AiKeptInfo } from '../../../../packages/canvas/src/editor/useCanvasAiReview'
import type { CanvasContent } from '../../../../packages/canvas/src/types'

const page = (...ids: string[]): CanvasContent => ({ type: 'canvas', blocks: ids.map(id => ({ id, type: 'canvas-text', props: {} })) })

function setup(start: CanvasContent) {
  let current = start
  const active: boolean[] = []
  const kept: AiKeptInfo[] = []
  const replaceContent = vi.fn((c: CanvasContent) => { current = c })
  const ai = useCanvasAiReview({
    toJSON: () => current,
    replaceContent,
    onActive: a => active.push(a),
    onKept: info => kept.push(info),
  })
  return { ai, active, kept, replaceContent, get current() { return current } }
}

describe('useCanvasAiReview', () => {
  it('appends a generated draft to the page as it was, and Discard puts that page back', async () => {
    const t = setup(page('a'))
    t.ai.onGenerated(page('g1'), { mode: 'append', description: 'more' } as never)
    expect(t.current.blocks.map(b => b.id)).toEqual(['a', 'g1'])
    // Regenerating replaces only the generated part, not the first draft too.
    t.ai.onGenerated(page('g2'), { mode: 'append', description: 'more' } as never)
    expect(t.current.blocks.map(b => b.id)).toEqual(['a', 'g2'])
    await nextTick()
    expect(t.active).toEqual([true])
    t.ai.discard()
    expect(t.current.blocks.map(b => b.id)).toEqual(['a'])
    expect(t.ai.review.value).toBeNull()
  })

  it('keeps an edit, lists the changed blocks and reports what was kept', () => {
    const t = setup(page('a', 'b'))
    t.ai.onEdited({
      content: page('a', 'b2'),
      summary: 'Shorter intro',
      changes: [
        { kind: 'updated', blockId: 'a', blockName: 'Text' },
        { kind: 'removed', blockId: 'b', blockName: 'Text' },
        { kind: 'added', blockId: 'b2', blockName: 'Text' },
      ],
      skipped: 0,
    } as never, 'make it shorter')
    expect([...t.ai.changedIds.value]).toEqual(['a', 'b2'])
    expect(t.ai.basePage.value.blocks.map(b => b.id)).toEqual(['a', 'b'])
    t.ai.keep()
    expect(t.kept).toEqual([{ kind: 'edit', instruction: 'make it shorter', summary: 'Shorter intro' }])
    expect(t.current.blocks.map(b => b.id)).toEqual(['a', 'b2'])
  })

  it('reports a kept generated draft with its description', () => {
    const t = setup(page())
    t.ai.onGenerated(page('g'), { mode: 'replace', description: 'A bakery home page' } as never)
    t.ai.keep()
    expect(t.kept).toEqual([{ kind: 'generate', instruction: 'A bakery home page', summary: '' }])
  })

  it('forgets a draft without touching the page', () => {
    const t = setup(page('a'))
    t.ai.onGenerated(page('g'), { mode: 'replace', description: '' } as never)
    t.replaceContent.mockClear()
    t.ai.forget()
    expect(t.ai.review.value).toBeNull()
    expect(t.replaceContent).not.toHaveBeenCalled()
  })
})

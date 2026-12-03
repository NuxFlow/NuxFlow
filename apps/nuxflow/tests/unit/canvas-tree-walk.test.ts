import { describe, expect, it } from 'vitest'
import { blocksOfType, eachBlock, findBlock } from '@nuxflow/canvas/tree'

const page = {
  blocks: [
    { id: 'a', type: 'canvas-heading', props: {} },
    null,
    'junk',
    {
      id: 'cols',
      type: 'canvas-columns',
      props: {},
      children: {
        left: [{ id: 'g1', type: 'canvas-gallery', props: { n: 1 } }],
        right: [{ id: 'g2', type: 'canvas-gallery', props: { n: 2 } }, 'not-a-block'],
        broken: 'not-a-list',
      },
    },
  ],
}

describe('canvas tree walkers on stored JSON', () => {
  it('visits every block, slots included, skipping junk', () => {
    const ids: string[] = []
    eachBlock(page, b => void ids.push(String(b.id)))
    expect(ids).toEqual(['a', 'cols', 'g1', 'g2'])
  })

  it('stops when the visitor returns false', () => {
    const ids: string[] = []
    eachBlock(page, (b) => {
      ids.push(String(b.id))
      if (b.id === 'cols') return false
    })
    expect(ids).toEqual(['a', 'cols'])
  })

  it('finds a block by id, and by id and type', () => {
    expect(findBlock(page, 'g2')?.props).toEqual({ n: 2 })
    expect(findBlock(page, 'g2', 'canvas-gallery')?.id).toBe('g2')
    expect(findBlock(page, 'g2', 'canvas-hero')).toBeNull()
    expect(findBlock(page, 'missing')).toBeNull()
  })

  it('lists blocks of a type in order, from a document or a bare list', () => {
    expect(blocksOfType(page, 'canvas-gallery').map(b => b.id)).toEqual(['g1', 'g2'])
    expect(blocksOfType(page.blocks, 'canvas-gallery')).toHaveLength(2)
  })

  it('tolerates content that is not a Canvas document', () => {
    expect(blocksOfType(null, 'x')).toEqual([])
    expect(blocksOfType({ type: 'doc', content: [] }, 'x')).toEqual([])
    expect(findBlock('text', 'a')).toBeNull()
  })
})

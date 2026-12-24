// The Canvas block catalog and page check outside agents (MCP) go through
// (packages/canvas/src/ai/agent.ts, plan 25 D1 + D2).
import { describe, it, expect } from 'vitest'
import { agentBlockCatalog, agentBlockDetail, agentFieldValue, agentPageOutline, applyAgentPageEdits, checkAgentCanvasBlocks } from '@nuxflow/canvas/ai'

let n = 0
const newId = () => `new-${++n}`

const stored = {
  type: 'canvas',
  blocks: [
    { id: 'hero1', type: 'canvas-hero', props: { headline: 'Old', subtext: 'Keep me', padding: { top: 90, right: 0, bottom: 90, left: 0, unit: 'px' } } },
    { id: 'plug1', type: 'acme/widget', props: { colour: 'red' } },
    {
      id: 'cols1',
      type: 'canvas-columns',
      props: { columns: '2', layout: 'equal' },
      children: { col1: [{ id: 'kid1', type: 'canvas-text', props: { content: '<p>Left</p>' } }], col2: [] },
    },
  ],
}

function check(blocks: unknown, existing: unknown = stored) {
  return checkAgentCanvasBlocks(blocks, { existing, newId })
}

describe('agentBlockCatalog / agentBlockDetail', () => {
  it('lists every built-in block, marking the ones a person sets up', () => {
    const list = agentBlockCatalog()
    const hero = list.find(b => b.type === 'canvas-hero')!
    expect(hero.suggested).toBe(true)
    expect(list.find(b => b.type === 'canvas-footer')!.suggested).toBe(false)
    expect(list.find(b => b.type === 'canvas-columns')!.slots).toEqual(['col1', 'col2', 'col3', 'col4'])
  })

  it('gives one block\'s settings, defaults and an example', () => {
    const detail = agentBlockDetail('canvas-text')!
    expect(detail.fields.map(f => f.key)).toEqual(['content', 'align', 'padding'])
    expect(detail.fields.find(f => f.key === 'align')!.options).toEqual(['left', 'center', 'right'])
    expect(detail.example).toEqual({ type: 'canvas-text', props: detail.defaultProps })
    expect(agentBlockDetail('nope')).toBeNull()
  })

  it('shows a key with choices that depend on other settings once, with every choice', () => {
    const layout = agentBlockDetail('canvas-columns')!.fields.filter(f => f.key === 'layout')
    expect(layout).toHaveLength(1)
    expect(layout[0]!.options).toEqual(expect.arrayContaining(['equal', '2-1', '2-1-1']))
  })
})

describe('agentFieldValue', () => {
  it('checks values against the field', () => {
    expect(agentFieldValue({ key: 'u', label: 'U', type: 'url' }, 'javascript:alert(1)')).toBeUndefined()
    expect(agentFieldValue({ key: 'u', label: 'U', type: 'url' }, '/contact')).toBe('/contact')
    expect(agentFieldValue({ key: 'i', label: 'I', type: 'icon' }, 'i-lucide-star')).toBe('i-lucide-star')
    expect(agentFieldValue({ key: 'i', label: 'I', type: 'icon' }, '"><script>')).toBeUndefined()
    expect(agentFieldValue({ key: 'm', label: 'M', type: 'image' }, 'https://cdn.test/a.jpg')).toEqual({ url: 'https://cdn.test/a.jpg' })
    expect(agentFieldValue({ key: 'g', label: 'G', type: 'images' }, [{ url: '/a.jpg', alt: 'A' }, { url: 'data:x' }])).toBe(JSON.stringify([{ url: '/a.jpg', alt: 'A' }]))
    expect(agentFieldValue({ key: 'p', label: 'P', type: 'spacing' }, { top: 1, right: 2, bottom: 3, left: 4, unit: 'em' })).toBeUndefined()
    expect(agentFieldValue({ key: 's', label: 'S', type: 'select', options: [{ label: 'A', value: 'a' }] }, 'b')).toBeUndefined()
  })
})

describe('checkAgentCanvasBlocks', () => {
  it('keeps a stored block\'s id and every setting the agent left out', () => {
    const res = check([{ id: 'hero1', type: 'canvas-hero', props: { headline: 'New' } }])
    if ('problem' in res) throw new Error(res.problem)
    expect(res.blocks[0]!.id).toBe('hero1')
    expect(res.blocks[0]!.props).toMatchObject({ headline: 'New', subtext: 'Keep me', padding: { top: 90 } })
    expect(res.notes).toEqual([])
  })

  it('starts a new block from its defaults and gives it an id', () => {
    const res = check([{ type: 'canvas-text', props: { content: '<p>Hi</p>' } }])
    if ('problem' in res) throw new Error(res.problem)
    expect(res.blocks[0]!.id).toMatch(/^new-/)
    expect(res.blocks[0]!.props).toMatchObject({ content: '<p>Hi</p>', align: 'left' })
  })

  it('keeps a plugin block already on the page, and refuses an unknown new one', () => {
    const kept = check([{ id: 'plug1', type: 'acme/widget', props: { colour: 'blue' } }])
    if ('problem' in kept) throw new Error(kept.problem)
    expect(kept.blocks[0]!.props).toEqual({ colour: 'blue' })

    const refused = check([{ id: 'x', type: 'acme/widget' }])
    expect('problem' in refused && refused.problem).toContain('unknown block type')
  })

  it('notes invalid or unknown settings instead of storing them', () => {
    const res = check([{ id: 'hero1', type: 'canvas-hero', props: { align: 'diagonal', ctaUrl: 'javascript:x', wobble: 1, hideOnMobile: true } }])
    if ('problem' in res) throw new Error(res.problem)
    const props = res.blocks[0]!.props
    expect(props.align).not.toBe('diagonal')
    expect(props.ctaUrl).not.toBe('javascript:x')
    expect(props).not.toHaveProperty('wobble')
    expect(props.hideOnMobile).toBe(true)
    expect(res.notes).toHaveLength(3)
  })

  it('keeps a Columns block\'s children when they\'re left out, and checks slots', () => {
    const res = check([{ id: 'cols1', type: 'canvas-columns', props: { layout: '2-1' } }])
    if ('problem' in res) throw new Error(res.problem)
    expect(res.blocks[0]!.children!.col1![0]!.id).toBe('kid1')
    expect(res.blocks[0]!.props.layout).toBe('2-1')

    const badSlot = check([{ id: 'cols1', type: 'canvas-columns', children: { col9: [] } }])
    expect('problem' in badSlot && badSlot.problem).toContain('no slot "col9"')
    const nested = check([{ type: 'canvas-columns', children: { col1: [{ type: 'canvas-columns' }] } }])
    expect('problem' in nested && nested.problem).toContain('can\'t go inside')
  })

  it('accepts the choices that apply to the column count, and raises the count for filled columns', () => {
    const res = check([{ type: 'canvas-columns', props: { columns: '3', layout: '2-1-1' }, children: { col1: [], col2: [], col3: [], col4: [{ type: 'canvas-text' }] } }])
    if ('problem' in res) throw new Error(res.problem)
    expect(res.blocks[0]!.props.layout).toBe('2-1-1')
    expect(res.blocks[0]!.props.columns).toBe('4')
    expect(res.notes.join(' ')).toContain('raised to 4')
  })

  it('gives a repeated id a new one', () => {
    const res = check([{ id: 'hero1', type: 'canvas-hero' }, { id: 'hero1', type: 'canvas-hero' }])
    if ('problem' in res) throw new Error(res.problem)
    expect(res.blocks[1]!.id).not.toBe('hero1')
    expect(res.notes[0]).toContain('used twice')
  })

  it('refuses something that isn\'t a list of blocks', () => {
    expect('problem' in check('nope')).toBe(true)
    expect('problem' in check([{ props: {} }])).toBe(true)
    expect('problem' in check([{ type: 'canvas-text', props: [] }])).toBe(true)
  })
})

describe('checkAgentCanvasBlocks: global blocks', () => {
  const globalBlocks = [{ id: 'tpl1', name: 'Opening times' }]

  it('places a global block only by a saved global block\'s id', () => {
    const ok = checkAgentCanvasBlocks([{ type: 'canvas-global', props: { templateId: 'tpl1' } }], { existing: null, newId, globalBlocks })
    expect('blocks' in ok && ok.blocks[0]!.props.templateId).toBe('tpl1')
    expect('blocks' in ok && ok.blocks[0]!.props.templateName).toBe('Opening times')

    const bad = checkAgentCanvasBlocks([{ type: 'canvas-global', props: { templateId: 'made-up' } }], { existing: null, newId, globalBlocks })
    expect('problem' in bad && bad.problem).toContain('list_saved_blocks')
    expect('problem' in checkAgentCanvasBlocks([{ type: 'canvas-global', props: {} }], { existing: null, newId })).toBe(true)
  })

  it('keeps a global block already on the page as it is', () => {
    const existing = { type: 'canvas', blocks: [{ id: 'g1', type: 'canvas-global', props: { templateId: 'gone', templateName: 'Old' } }] }
    const kept = checkAgentCanvasBlocks([{ id: 'g1', type: 'canvas-global', props: { templateId: 'gone', templateName: 'Old' } }], { existing, newId, globalBlocks })
    expect('blocks' in kept).toBe(true)
  })
})

describe('applyAgentPageEdits (edit_canvas_page)', () => {
  const page = stored.blocks
  let k = 0
  const ids = () => `ins-${++k}`

  it('outlines the page with only the changed settings, then the page check rebuilds the rest', () => {
    const res = applyAgentPageEdits(page, [{ op: 'update', id: 'hero1', props: { headline: 'New' } }], { newId: ids })
    if ('problem' in res) throw new Error(res.problem)
    expect(res.changes).toEqual(['Changed headline on canvas-hero hero1'])
    const checked = check(res.blocks)
    if ('problem' in checked) throw new Error(checked.problem)
    expect(checked.blocks[0]!.props).toMatchObject({ headline: 'New', subtext: 'Keep me', padding: { top: 90 } })
    expect(checked.blocks[1]).toMatchObject({ id: 'plug1', props: { colour: 'red' } })
    expect(checked.blocks[2]!.children!.col1![0]).toMatchObject({ id: 'kid1', props: { content: '<p>Left</p>' } })
  })

  it('inserts after a block, into a slot, moves and removes', () => {
    const res = applyAgentPageEdits(page, [
      { op: 'insert', block: { type: 'canvas-text', props: { content: '<p>Hi</p>' } }, after: 'hero1' },
      { op: 'insert', block: { type: 'canvas-text', props: { content: '<p>Right</p>' } }, parent: 'cols1', slot: 'col2' },
      { op: 'move', id: 'kid1', parent: 'cols1', slot: 'col2', after: 'ins-' + (k + 2) },
      { op: 'remove', id: 'plug1' },
      { op: 'move', id: 'cols1' },
    ], { newId: ids })
    if ('problem' in res) throw new Error(res.problem)
    const checked = check(res.blocks)
    if ('problem' in checked) throw new Error(checked.problem)
    expect(checked.blocks.map(b => b.id)).toEqual(['cols1', 'hero1', `ins-${k - 1}`])
    const cols = checked.blocks[0]!
    expect(cols.children!.col1).toEqual([])
    expect(cols.children!.col2!.map(b => b.id)).toEqual([`ins-${k}`, 'kid1'])
    expect(checked.blocks[2]!.props.content).toBe('<p>Hi</p>')
  })

  it('refuses the whole list on a bad edit', () => {
    expect(applyAgentPageEdits(page, [{ op: 'update', id: 'nope', props: { a: 1 } }], { newId: ids })).toMatchObject({ problem: expect.stringContaining('no block with id "nope"') })
    expect(applyAgentPageEdits(page, [{ op: 'insert', block: { type: 'canvas-text' }, after: 'kid1' }], { newId: ids })).toMatchObject({ problem: expect.stringContaining('isn\'t in that list') })
    expect(applyAgentPageEdits(page, [{ op: 'move', id: 'cols1', parent: 'cols1', slot: 'col1' }], { newId: ids })).toMatchObject({ problem: expect.stringContaining('inside itself') })
    expect(applyAgentPageEdits(page, [{ op: 'insert', block: { type: 'canvas-text' }, parent: 'cols1' }], { newId: ids })).toMatchObject({ problem: expect.stringContaining('slot') })
    expect(applyAgentPageEdits(page, [], { newId: ids })).toHaveProperty('problem')
    // A slot the block doesn't have is caught by the page check.
    const res = applyAgentPageEdits(page, [{ op: 'insert', block: { type: 'canvas-text' }, parent: 'cols1', slot: 'col9' }], { newId: ids })
    expect('problem' in check('problem' in res ? [] : res.blocks)).toBe(true)
  })

  it('outlines a page for reading, cutting very long text', () => {
    const out = agentPageOutline([{ id: 'a', type: 'canvas-text', props: { content: 'x'.repeat(2500) } }])
    expect(String(out[0]!.props.content)).toContain('cut short: 2500 characters')
  })
})

import { describe, it, expect } from 'vitest'
import { folderAndInside, folderTree } from '../../app/utils/media-folders'

const f = (id: string, name: string, parentId: string | null = null) => ({ id, name, parentId, fileCount: 0 })

describe('folderTree', () => {
  it('lists each folder followed by the ones inside it, by name, with its path', () => {
    const rows = folderTree([f('b', 'Brand'), f('w', 'Weddings'), f('s', 'Smith', 'w'), f('a', 'Adams', 'w')])
    expect(rows.map(r => [r.path, r.depth])).toEqual([['Brand', 0], ['Weddings', 0], ['Weddings / Adams', 1], ['Weddings / Smith', 1]])
  })

  it('shows a folder whose parent is gone at the top, and survives a loop', () => {
    expect(folderTree([f('x', 'Orphan', 'gone')]).map(r => r.depth)).toEqual([0])
    expect(folderTree([f('a', 'A', 'b'), f('b', 'B', 'a')])).toEqual([])
  })
})

describe('folderAndInside', () => {
  it('finds every folder inside, at any depth', () => {
    const all = [f('a', 'A'), f('b', 'B', 'a'), f('c', 'C', 'b'), f('d', 'D')]
    expect([...folderAndInside(all, 'a')].sort()).toEqual(['a', 'b', 'c'])
  })
})

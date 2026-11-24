import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect } from 'vitest'

// The dashboard's setup checklist links each item to a heading in docs/installation.md.
// Renaming or renumbering a heading silently broke two of those links once; this keeps them
// in step. GitHub's heading anchor: lower-case, punctuation dropped, spaces to dashes.
function githubAnchor(heading: string): string {
  return heading.trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/\s/g, '-')
}

describe('setup checklist links', () => {
  it('point at headings that exist in docs/installation.md', () => {
    const doc = readFileSync(resolve(import.meta.dirname, '../../../../docs/installation.md'), 'utf8')
    const anchors = new Set(doc.split('\n').filter(l => /^#{1,6} /.test(l)).map(l => githubAnchor(l.replace(/^#+ /, '').replace(/`/g, ''))))
    const source = readFileSync(resolve(import.meta.dirname, '../../server/utils/setup-checklist.ts'), 'utf8')
    const used = [...source.matchAll(/docsAnchor: '([^']+)'/g)].map(m => m[1]!)
    expect(used.length).toBeGreaterThan(5)
    expect(used.filter(a => !anchors.has(a))).toEqual([])
  })
})

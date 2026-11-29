import { describe, it, expect, afterEach } from 'vitest'
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import { buildThemeBundleZip } from '../src/utils/theme-bundle'

describe('CLI theme bundle zip builder', () => {
  const tempDirs: string[] = []

  afterEach(async () => {
    await Promise.all(tempDirs.map(d => rm(d, { recursive: true, force: true })))
    tempDirs.length = 0
  })

  async function makeDir() {
    const dir = await mkdtemp(join(tmpdir(), 'nuxflow-theme-test-'))
    tempDirs.push(dir)
    return dir
  }

  it('returns null for bare CSS themes with no demo, images, or thumbnail', async () => {
    const dir = await makeDir()
    const zip = await buildThemeBundleZip(dir, { name: 'Minimal', version: '1.0.0' }, 'body {}')
    expect(zip).toBeNull()
  })

  it('packs theme.css, theme.json, preview.jpg, demo.json, and images/*', async () => {
    const dir = await makeDir()
    await writeFile(join(dir, 'demo.json'), '{"content":[]}')
    await writeFile(join(dir, 'preview.jpg'), new Uint8Array([1, 2, 3]))
    await mkdir(join(dir, 'images'))
    await writeFile(join(dir, 'images/hero.png'), new Uint8Array([4, 5, 6]))

    const zip = await buildThemeBundleZip(dir, { name: 'Studio', version: '1.2.0' }, 'body { color: red; }')
    expect(zip).not.toBeNull()

    const entries = unzipSync(zip!)
    expect(Object.keys(entries).sort()).toEqual([
      'demo.json',
      'images/hero.png',
      'preview.jpg',
      'theme.css',
      'theme.json',
    ])
    const meta = JSON.parse(new TextDecoder().decode(entries['theme.json'])) as Record<string, string>
    expect(meta).toEqual({ name: 'Studio', version: '1.2.0', thumbnail: 'preview.jpg' })
  })
})

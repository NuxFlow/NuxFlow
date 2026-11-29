import { readFile, readdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { zipSync } from 'fflate'

export interface ThemeManifest {
  name: string
  version: string
  deployedId?: string
  thumbnail?: string
}

const THUMBNAIL_CANDIDATES = [
  'preview.jpg',
  'preview.jpeg',
  'preview.png',
  'preview.webp',
  'thumbnail.jpg',
  'thumbnail.jpeg',
  'thumbnail.png',
  'thumbnail.webp',
]

function resolveThumbnailPath(dir: string, manifest: ThemeManifest): string | undefined {
  if (typeof manifest.thumbnail === 'string' && manifest.thumbnail.trim()) {
    const rel = manifest.thumbnail.trim().replace(/^\/+/, '')
    if (existsSync(join(dir, rel))) return rel
  }
  return THUMBNAIL_CANDIDATES.find(candidate => existsSync(join(dir, candidate)))
}

/**
 * Builds a theme zip archive when the theme directory includes demo content,
 * demo images, or a preview thumbnail. Returns `null` for bare CSS themes.
 */
export async function buildThemeBundleZip(
  dir: string,
  manifest: ThemeManifest,
  css: string,
): Promise<Uint8Array | null> {
  const demoPath = join(dir, 'demo.json')
  const imagesDir = join(dir, 'images')
  const hasDemo = existsSync(demoPath)
  const hasImages = existsSync(imagesDir)
  const thumbPath = resolveThumbnailPath(dir, manifest)
  if (!hasDemo && !hasImages && !thumbPath) return null

  const meta: Record<string, string> = {
    name: manifest.name,
    version: manifest.version,
    ...(thumbPath ? { thumbnail: thumbPath } : {}),
  }

  const files: Record<string, Uint8Array> = {
    'theme.css': new TextEncoder().encode(css),
    'theme.json': new TextEncoder().encode(JSON.stringify(meta, null, 2)),
  }

  if (hasDemo) {
    files['demo.json'] = new TextEncoder().encode(await readFile(demoPath, 'utf-8'))
  }

  if (thumbPath) {
    files[thumbPath] = await readFile(join(dir, thumbPath))
  }

  if (hasImages) {
    for (const entry of await readdir(imagesDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue
      files[`images/${entry.name}`] = await readFile(join(imagesDir, entry.name))
    }
  }

  return zipSync(files)
}

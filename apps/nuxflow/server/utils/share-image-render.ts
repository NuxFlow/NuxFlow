import satori, { init as initSatori } from 'satori/standalone'
import { initWasm as initResvg, Resvg } from '@resvg/resvg-wasm'
import yogaWasm from 'satori/yoga.wasm?module'
import resvgWasm from '@resvg/resvg-wasm/index_bg.wasm?module'
import { SHARE_IMAGE_HEIGHT, SHARE_IMAGE_WIDTH, type ShareImageNode } from '../../shared/lib/share-image'

/**
 * Draws a share image (shared/lib/share-image.ts) to PNG: satori lays it out as SVG and
 * resvg rasterises it, both WebAssembly bundled as Worker modules. Kept apart from
 * share-image.ts so tests can stand in for it (the `?module` imports only exist in the
 * Worker build).
 *
 * satori is pinned to 0.32: from 0.33 it also loads HarfBuzz compiled from bytes inlined
 * in its code, which Workers refuse (WebAssembly must arrive as a bundled module).
 */

let ready: Promise<void> | null = null

function initOnce(): Promise<void> {
  ready ??= Promise.all([initSatori(yogaWasm), initResvg(resvgWasm)]).then(() => undefined).catch((err) => {
    ready = null
    throw err
  })
  return ready
}

export interface ShareImageFont { name: string; data: ArrayBuffer; weight: 400 | 700 }

export async function renderShareImagePng(node: ShareImageNode, fonts: ShareImageFont[]): Promise<Uint8Array> {
  await initOnce()
  const svg = await satori(node as unknown as Parameters<typeof satori>[0], {
    width: SHARE_IMAGE_WIDTH,
    height: SHARE_IMAGE_HEIGHT,
    fonts: fonts.map(f => ({ name: f.name, data: f.data, weight: f.weight, style: 'normal' as const })),
  })
  const resvg = new Resvg(svg, { fitTo: { mode: 'width', value: SHARE_IMAGE_WIDTH } })
  try {
    return resvg.render().asPng()
  } finally {
    resvg.free()
  }
}

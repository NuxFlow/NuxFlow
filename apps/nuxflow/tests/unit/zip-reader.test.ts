import { describe, expect, it } from 'vitest'
import { strToU8, Zip, ZipDeflate, ZipPassThrough, zipSync } from 'fflate'
import { memoryZipSource, openZip, r2ZipSource } from '../../server/utils/backup-restore/zip-reader'

const MAX = 100 * 1024 * 1024
const text = (bytes: Uint8Array | undefined) => (bytes ? new TextDecoder().decode(bytes) : undefined)

/** A zip written as a stream: sizes only in the data descriptors, not the local headers. */
function streamedZip(files: Record<string, string>): Uint8Array {
  const parts: Uint8Array[] = []
  const zip = new Zip((err, chunk) => {
    if (err) throw err
    parts.push(chunk)
  })
  for (const [name, body] of Object.entries(files)) {
    const entry = name.endsWith('.jpg') ? new ZipPassThrough(name) : new ZipDeflate(name, { level: 6 })
    zip.add(entry)
    entry.push(strToU8(body), true)
  }
  zip.end()
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.length }
  return out
}

/** Just what r2ZipSource() calls on a bucket: ranged gets. */
function fakeBucket(data: Uint8Array) {
  const calls: Array<{ offset: number; length: number }> = []
  const bucket = {
    async get(_key: string, opts: { range: { offset: number; length: number } }) {
      calls.push(opts.range)
      const { offset, length } = opts.range
      const slice = data.slice(offset, offset + length)
      return { arrayBuffer: async () => slice.buffer }
    },
  }
  return { bucket: bucket as unknown as R2Bucket, calls }
}

describe('openZip (QA BUG-054)', () => {
  it('reads deflated and stored entries one at a time', async () => {
    const data = zipSync({
      'backup.json': strToU8('{"version":1}'),
      'media/a.jpg': [strToU8('raw-bytes'), { level: 0 }],
    })
    const zip = await openZip(memoryZipSource(data), MAX)
    expect(zip.names.sort()).toEqual(['backup.json', 'media/a.jpg'])
    expect(text(await zip.read('backup.json'))).toBe('{"version":1}')
    expect(text(await zip.read('media/a.jpg'))).toBe('raw-bytes')
    expect(await zip.read('missing.txt')).toBeUndefined()
    expect(zip.has('missing.txt')).toBe(false)
  })

  it('reads a streamed zip, whose local headers carry no sizes', async () => {
    const zip = await openZip(memoryZipSource(streamedZip({ 'backup.json': '{"a":"' + 'x'.repeat(5000) + '"}', 'media/b.jpg': 'jpeg' })), MAX)
    expect(text(await zip.read('backup.json'))?.length).toBe(5008)
    expect(text(await zip.read('media/b.jpg'))).toBe('jpeg')
  })

  it('reads from R2 by range, never the whole object', async () => {
    const big = 'y'.repeat(200_000)
    const data = zipSync({ 'backup.json': strToU8('{}'), 'media/big.bin': [strToU8(big), { level: 0 }] })
    const { bucket, calls } = fakeBucket(data)
    const zip = await openZip(r2ZipSource(bucket, 'k', data.length), MAX)
    expect(text(await zip.read('backup.json'))).toBe('{}')
    expect(calls.every(c => c.length < data.length)).toBe(true)
    expect((await zip.read('media/big.bin'))?.length).toBe(200_000)
  })

  it('refuses path traversal and archives over the limit', async () => {
    await expect(openZip(memoryZipSource(zipSync({ '../evil.txt': strToU8('x') })), MAX)).rejects.toMatchObject({ statusCode: 400 })
    await expect(openZip(memoryZipSource(zipSync({ 'a.txt': strToU8('x'.repeat(2000)) })), 1000)).rejects.toMatchObject({ statusCode: 413 })
  })

  it('stops an entry that inflates past the size its header gives', async () => {
    const data = zipSync({ 'bomb.txt': strToU8('z'.repeat(10_000)) })
    // Make the central directory claim 10 bytes.
    const view = new DataView(data.buffer)
    for (let i = data.length - 22; i >= 0; i--) {
      if (view.getUint32(i, true) === 0x02014B50) { view.setUint32(i + 24, 10, true); break }
    }
    const zip = await openZip(memoryZipSource(data), MAX)
    await expect(zip.read('bomb.txt')).rejects.toMatchObject({ statusCode: 413 })
  })

  it('refuses something that is not a zip', async () => {
    await expect(openZip(memoryZipSource(strToU8('PK but not really a zip file at all')), MAX)).rejects.toMatchObject({ statusCode: 400 })
  })
})

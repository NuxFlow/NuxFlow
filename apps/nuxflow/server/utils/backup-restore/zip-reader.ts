import { Inflate } from 'fflate'
import { badRequest, httpError } from '../response'

/**
 * Reads a backup .zip a piece at a time (QA BUG-054). A restore used to hold the whole
 * upload plus a parsed copy and run `unzipSync()` over the full archive once per file,
 * which went over a Worker's 128 MB for an ordinary 35 MB backup. Here the archive lives
 * wherever its source keeps it (R2 for an upload, or one buffer), the central directory
 * is read once, and each entry is fetched by range and inflated on its own.
 */
export interface ZipSource {
  size: number
  read(offset: number, length: number): Promise<Uint8Array>
}

export function memoryZipSource(data: Uint8Array): ZipSource {
  return {
    size: data.byteLength,
    read: async (offset, length) => data.subarray(offset, offset + length),
  }
}

export function r2ZipSource(bucket: R2Bucket, key: string, size: number): ZipSource {
  return {
    size,
    async read(offset, length) {
      if (length <= 0) return new Uint8Array(0)
      const obj = await bucket.get(key, { range: { offset, length } })
      if (!obj) throw httpError({ status: 500, message: 'The uploaded backup went missing during the restore — try again.' })
      return new Uint8Array(await obj.arrayBuffer())
    },
  }
}

interface ZipEntry {
  method: number
  compressedSize: number
  size: number
  localOffset: number
}

export interface ZipReader {
  names: string[]
  has(name: string): boolean
  /** The entry's bytes, or undefined when the archive has no such entry. */
  read(name: string): Promise<Uint8Array | undefined>
}

const EOCD_SIG = 0x06054B50
const CD_SIG = 0x02014B50
const LOCAL_SIG = 0x04034B50
const EOCD_MIN = 22
const MAX_COMMENT = 0xFFFF

function view(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
}

/**
 * Opens the archive: reads its central directory and checks it the way
 * `validateZipArchive()` does — no path traversal (Zip Slip), no ZIP64, and a declared
 * total no bigger than `maxUncompressed` (Zip Bomb; each entry is also stopped at its
 * declared size while inflating, so a lying header can't get past it).
 */
export async function openZip(source: ZipSource, maxUncompressed: number): Promise<ZipReader> {
  if (source.size < EOCD_MIN) throw badRequest('Invalid zip file: too short')
  const tailLength = Math.min(source.size, EOCD_MIN + MAX_COMMENT)
  const tailStart = source.size - tailLength
  const tail = await source.read(tailStart, tailLength)
  const tv = view(tail)
  let eocd = -1
  for (let i = tail.length - EOCD_MIN; i >= 0; i--) {
    if (tv.getUint32(i, true) === EOCD_SIG) { eocd = i; break }
  }
  if (eocd === -1) throw badRequest('Invalid zip file: EOCD record not found')

  const records = tv.getUint16(eocd + 10, true)
  const cdSize = tv.getUint32(eocd + 12, true)
  const cdOffset = tv.getUint32(eocd + 16, true)
  if (records === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF) {
    throw httpError({ status: 413, message: 'Decompression limit exceeded: ZIP64 archives are not supported' })
  }
  if (cdOffset + cdSize > source.size) throw badRequest('Invalid zip file: central directory out of bounds')

  const cd = cdOffset >= tailStart
    ? tail.subarray(cdOffset - tailStart, cdOffset - tailStart + cdSize)
    : await source.read(cdOffset, cdSize)
  const cv = view(cd)
  const entries = new Map<string, ZipEntry>()
  const decoder = new TextDecoder()
  let at = 0
  let total = 0
  for (let r = 0; r < records; r++) {
    if (at + 46 > cd.length || cv.getUint32(at, true) !== CD_SIG) {
      throw badRequest('Invalid zip file: broken central directory')
    }
    const method = cv.getUint16(at + 10, true)
    const compressedSize = cv.getUint32(at + 20, true)
    const size = cv.getUint32(at + 24, true)
    const nameLen = cv.getUint16(at + 28, true)
    const extraLen = cv.getUint16(at + 30, true)
    const commentLen = cv.getUint16(at + 32, true)
    const localOffset = cv.getUint32(at + 42, true)
    if (size === 0xFFFFFFFF || compressedSize === 0xFFFFFFFF || localOffset === 0xFFFFFFFF) {
      throw httpError({ status: 413, message: 'Decompression limit exceeded: ZIP64 archives are not supported' })
    }
    if (at + 46 + nameLen + extraLen + commentLen > cd.length) {
      throw badRequest('Invalid zip file: central directory record out of bounds')
    }
    const name = decoder.decode(cd.subarray(at + 46, at + 46 + nameLen)).replace(/\\/g, '/')
    if (name.includes('..') || name.startsWith('/') || /^[a-z]:/i.test(name)) {
      throw badRequest(`Directory traversal detected in zip entry: ${name}`)
    }
    total += size
    if (total > maxUncompressed) {
      throw httpError({ status: 413, message: 'Decompression limit exceeded: the backup unpacks to more than the 100 MB limit' })
    }
    if (!name.endsWith('/')) entries.set(name, { method, compressedSize, size, localOffset })
    at += 46 + nameLen + extraLen + commentLen
  }

  return {
    names: [...entries.keys()],
    has: name => entries.has(name),
    async read(name) {
      const entry = entries.get(name)
      if (!entry) return undefined
      const header = await source.read(entry.localOffset, 30)
      const hv = view(header)
      if (header.length < 30 || hv.getUint32(0, true) !== LOCAL_SIG) {
        throw badRequest(`Invalid zip file: broken entry "${name}"`)
      }
      // The local header's name/extra lengths can differ from the central directory's;
      // the sizes come from the central directory (streamed zips leave them 0 here).
      const dataStart = entry.localOffset + 30 + hv.getUint16(26, true) + hv.getUint16(28, true)
      const compressed = await source.read(dataStart, entry.compressedSize)
      if (entry.method === 0) return compressed
      if (entry.method !== 8) throw badRequest(`Invalid zip file: "${name}" uses an unsupported compression method`)
      return inflateBounded(compressed, entry.size, name)
    },
  }
}

function inflateBounded(compressed: Uint8Array, size: number, name: string): Uint8Array {
  const out = new Uint8Array(size)
  let written = 0
  const inflater = new Inflate((chunk) => {
    if (written + chunk.length > size) {
      throw httpError({ status: 413, message: `Decompression limit exceeded: "${name}" is bigger than its header says` })
    }
    out.set(chunk, written)
    written += chunk.length
  })
  inflater.push(compressed, true)
  if (written !== size) throw badRequest(`Invalid zip file: "${name}" is damaged`)
  return out
}

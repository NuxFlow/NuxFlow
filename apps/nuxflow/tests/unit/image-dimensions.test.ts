import { describe, it, expect } from 'vitest'
import { extractImageDimensions } from '../../server/utils/image-dimensions'
import { isAllowedMediaMimeType } from '../../server/utils/media-upload'

function buf(bytes: number[]): ArrayBuffer {
  return new Uint8Array(bytes).buffer
}

describe('extractImageDimensions', () => {
  it('reads width/height from a PNG IHDR chunk', () => {
    const bytes = [
      0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, // signature
      0x00, 0x00, 0x00, 0x0D, // chunk length (13, unused by parser)
      0x49, 0x48, 0x44, 0x52, // "IHDR"
      0x00, 0x00, 0x01, 0x90, // width = 400 (BE)
      0x00, 0x00, 0x00, 0xC8, // height = 200 (BE)
      0x08, 0x06, 0x00, 0x00, 0x00, // rest of IHDR (bit depth etc, unused)
    ]
    expect(extractImageDimensions(buf(bytes), 'image/png')).toEqual({ width: 400, height: 200 })
  })

  it('reads width/height from a GIF logical screen descriptor', () => {
    const bytes = [
      0x47, 0x49, 0x46, 0x38, 0x39, 0x61, // "GIF89a"
      0x20, 0x03, // width = 800 (LE)
      0x58, 0x02, // height = 600 (LE)
      0x00, 0x00,
    ]
    expect(extractImageDimensions(buf(bytes), 'image/gif')).toEqual({ width: 800, height: 600 })
  })

  it('reads width/height from a baseline JPEG SOF0 marker', () => {
    const bytes = [
      0xFF, 0xD8, // SOI
      0xFF, 0xE0, 0x00, 0x10, // APP0 marker, length 16 (14 bytes of payload follow)
      0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00, // JFIF payload
      0xFF, 0xC0, 0x00, 0x11, // SOF0, length 17
      0x08, // precision
      0x01, 0x2C, // height = 300 (BE)
      0x02, 0x58, // width = 600 (BE)
      0x03, // component count (rest of SOF0 payload omitted — parser stops reading after width)
    ]
    expect(extractImageDimensions(buf(bytes), 'image/jpeg')).toEqual({ width: 600, height: 300 })
  })

  it('reads width/height from a WebP VP8X (extended) chunk', () => {
    const bytes = [
      0x52, 0x49, 0x46, 0x46, // "RIFF"
      0x00, 0x00, 0x00, 0x00, // file size (unused)
      0x57, 0x45, 0x42, 0x50, // "WEBP"
      0x56, 0x50, 0x38, 0x58, // "VP8X"
      0x0A, 0x00, 0x00, 0x00, // chunk size
      0x00, 0x00, 0x00, 0x00, // flags + reserved
      0xFF, 0x00, 0x00, // canvas width - 1 = 255 → width 256 (3-byte LE)
      0x7F, 0x00, 0x00, // canvas height - 1 = 127 → height 128 (3-byte LE)
    ]
    expect(extractImageDimensions(buf(bytes), 'image/webp')).toEqual({ width: 256, height: 128 })
  })

  it('reads width/height from a WebP VP8 (lossy) chunk', () => {
    const bytes = [
      0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, // RIFF....WEBP
      0x56, 0x50, 0x38, 0x20, // "VP8 "
      0x00, 0x00, 0x00, 0x00, // chunk size (unused)
      0x00, 0x00, 0x00, // frame tag (unused)
      0x9D, 0x01, 0x2A, // start code
      0x90, 0x01, // width = 400 (14-bit LE, top 2 bits are scale flags = 0)
      0xC8, 0x00, // height = 200 (14-bit LE)
    ]
    expect(extractImageDimensions(buf(bytes), 'image/webp')).toEqual({ width: 400, height: 200 })
  })

  it('reads width/height from a WebP VP8L (lossless) chunk', () => {
    // 14-bit (width-1) then 14-bit (height-1) packed little-endian across 3 bytes,
    // width-1=399 (400), height-1=199 (200): bits = 399 | (199 << 14) = 0x0C_E38F
    const packed = 399 | (199 << 14)
    const bytes = [
      0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
      0x56, 0x50, 0x38, 0x4C, // "VP8L"
      0x00, 0x00, 0x00, 0x00, // chunk size (unused)
      0x2F, // signature
      packed & 0xFF, (packed >> 8) & 0xFF, (packed >> 16) & 0xFF,
      0x00, 0x00, 0x00, 0x00, 0x00, 0x00, // padding — real WebP files always exceed the 30-byte floor
    ]
    expect(extractImageDimensions(buf(bytes), 'image/webp')).toEqual({ width: 400, height: 200 })
  })

  it('reads width/height from a little-endian and big-endian TIFF IFD', () => {
    // Little-endian TIFF ("II", 42, IFD at offset 8, 2 entries: ImageWidth=1024, ImageLength=768)
    const le = [
      0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00,
      0x02, 0x00,
      0x00, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, // tag 256 SHORT = 1024
      0x01, 0x01, 0x04, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x03, 0x00, 0x00, // tag 257 LONG = 768
    ]
    expect(extractImageDimensions(buf(le), 'image/tiff')).toEqual({ width: 1024, height: 768 })

    // Big-endian TIFF ("MM", 42, IFD at offset 8, 2 entries: 640x480)
    const be = [
      0x4D, 0x4D, 0x00, 0x2A, 0x00, 0x00, 0x00, 0x08,
      0x00, 0x02,
      0x01, 0x00, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x02, 0x80, 0x00, 0x00, // tag 256 SHORT = 640
      0x01, 0x01, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x01, 0xE0, 0x00, 0x00, // tag 257 SHORT = 480
    ]
    expect(extractImageDimensions(buf(be), 'image/tiff')).toEqual({ width: 640, height: 480 })
  })

  it('reads width/height from an AVIF ISOBMFF ispe box', () => {
    const box = (type: string, payload: number[]) => {
      const size = 8 + payload.length
      return [
        (size >> 24) & 0xFF, (size >> 16) & 0xFF, (size >> 8) & 0xFF, size & 0xFF,
        type.charCodeAt(0), type.charCodeAt(1), type.charCodeAt(2), type.charCodeAt(3),
        ...payload,
      ]
    }
    const ispe = box('ispe', [0, 0, 0, 0, 0x00, 0x00, 0x07, 0x80, 0x00, 0x00, 0x04, 0x38]) // 1920x1080
    const ipco = box('ipco', ispe)
    const iprp = box('iprp', ipco)
    const meta = box('meta', [0, 0, 0, 0, ...iprp])
    const ftyp = box('ftyp', [0x61, 0x76, 0x69, 0x66, 0, 0, 0, 0]) // "avif"
    expect(extractImageDimensions(buf([...ftyp, ...meta]), 'image/avif')).toEqual({ width: 1920, height: 1080 })
  })

  it('reads width/height from SVG width/height attributes and viewBox fallback', () => {
    const withAttrs = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="320px" height="180"></svg>').buffer
    expect(extractImageDimensions(withAttrs, 'image/svg+xml')).toEqual({ width: 320, height: 180 })

    const withViewBox = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"></svg>').buffer
    expect(extractImageDimensions(withViewBox, 'image/svg+xml')).toEqual({ width: 800, height: 450 })
  })

  it('rejects HEIC/HEIF in isAllowedMediaMimeType', () => {
    expect(isAllowedMediaMimeType('image/heic')).toBe(false)
    expect(isAllowedMediaMimeType('image/heif')).toBe(false)
    expect(isAllowedMediaMimeType('image/avif')).toBe(true)
  })

  it('returns null for an unrecognized mime type', () => {
    expect(extractImageDimensions(buf([0x00, 0x01, 0x02, 0x03]), 'image/bmp')).toBeNull()
  })

  it('returns null for a truncated/corrupt buffer instead of throwing', () => {
    expect(extractImageDimensions(buf([0x89, 0x50]), 'image/png')).toBeNull()
    expect(extractImageDimensions(buf([]), 'image/jpeg')).toBeNull()
  })

  it('returns null when the PNG signature does not match', () => {
    const bytes = Array.from({ length: 24 }, () => 0)
    expect(extractImageDimensions(buf(bytes), 'image/png')).toBeNull()
  })
})

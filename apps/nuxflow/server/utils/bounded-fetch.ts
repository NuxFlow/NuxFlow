import { safeFetch } from './ssrf'

export interface FetchedBytes {
  bytes: Uint8Array<ArrayBuffer>
  /** The server's Content-Type header as sent (callers reduce it with bareMimeType()). */
  contentType: string
}

/**
 * Downloads a remote file through safeFetch (SSRF-guarded, every redirect re-checked) and
 * stops reading once it passes `maxBytes`, so an outside server can't make the Worker buffer
 * an unbounded body. Used wherever a URL we didn't choose is downloaded into memory: the
 * MCP `upload_media` tool, the WordPress media import, images read for AI.
 */
export async function fetchBytesCapped(url: string, maxBytes: number, timeoutMs = 20_000): Promise<FetchedBytes> {
  // Wikimedia, w3.org and some hosts' bot protection refuse a request with no User-Agent
  // (QA GAP-019: images that curl downloads fine came back 403).
  const res = await safeFetch(url, {
    signal: AbortSignal.timeout(timeoutMs),
    headers: { 'User-Agent': 'NuxFlow-Fetch/1.0 (+https://nuxflow.dev)', 'Accept': '*/*' },
  })
  if (!res.ok || !res.body) {
    await res.body?.cancel().catch(() => {})
    throw new Error(`The file couldn't be downloaded (HTTP ${res.status}).`)
  }
  const tooLarge = `The file is larger than ${Math.floor(maxBytes / (1024 * 1024))} MB.`
  if (Number(res.headers.get('content-length') ?? 0) > maxBytes) {
    await res.body.cancel().catch(() => {})
    throw new Error(tooLarge)
  }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      throw new Error(tooLarge)
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let at = 0
  for (const c of chunks) {
    bytes.set(c, at)
    at += c.byteLength
  }
  return { bytes, contentType: res.headers.get('content-type') ?? '' }
}

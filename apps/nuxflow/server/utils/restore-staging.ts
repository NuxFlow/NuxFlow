import { ulid } from 'ulid'

/**
 * Backup uploads go straight into R2 before Nitro sees the request (QA BUG-054).
 *
 * Nitro's Cloudflare handler reads every request body into one buffer before any route
 * runs, so a 35 MB backup was in memory at least once more than the route's own copies,
 * and a restore went over the Worker's 128 MB. `server/cloudflare-entry.ts` calls
 * `stageRestoreUpload()` first: for a raw-body POST to the restore route it streams the
 * body into R2 and hands Nitro the same request with no body and a header naming the
 * staged object. `restore.post.ts` reads the archive back from R2 by range.
 *
 * The header is only ever set here: every incoming copy of it is removed, or anyone could
 * point the restore route at another upload being staged. The entry deletes the object
 * once the response is ready; `pruneRestoreStaging()` (nightly) catches any left behind by
 * a Worker that died mid-restore.
 */
export const RESTORE_UPLOAD_HEADER = 'x-nuxflow-restore-upload'
export const RESTORE_SIZE_HEADER = 'x-nuxflow-restore-size'
export const RESTORE_STAGING_PREFIX = '_private/_restore-staging/'
/** The restore route's upload limit, plus room for nothing else (the body is the file). */
export const MAX_RESTORE_UPLOAD_BYTES = 100 * 1024 * 1024
/** Content types the Restore tab sends the file as, raw (anything else is a multipart form). */
export const RAW_RESTORE_TYPES = ['application/octet-stream', 'application/zip', 'application/x-zip-compressed', 'application/json']

const RESTORE_PATH = '/api/v1/restore'
const STAGED_KEY = /^_private\/_restore-staging\/[0-9A-Z]{26}\.upload$/

interface StagingEnv { MEDIA_BUCKET?: R2Bucket }

export function isRawRestoreType(contentType: string | null | undefined): boolean {
  const type = (contentType ?? '').toLowerCase()
  return RAW_RESTORE_TYPES.some(t => type.startsWith(t))
}

/** A staged key as the route may trust it (set by the entry, shaped like one). */
export function stagedRestoreKey(value: string | null | undefined): string | null {
  return value && STAGED_KEY.test(value) ? value : null
}

function withoutHeader(request: Request, extra?: Record<string, string>, dropBody = false): Request {
  const headers = new Headers(request.headers)
  headers.delete(RESTORE_UPLOAD_HEADER)
  headers.delete(RESTORE_SIZE_HEADER)
  for (const [k, v] of Object.entries(extra ?? {})) headers.set(k, v)
  if (dropBody) {
    headers.delete('content-length')
    return new Request(request.url, { method: request.method, headers, body: null, redirect: request.redirect })
  }
  return new Request(request, { headers })
}

/**
 * Returns the request Nitro should handle and, when an upload was staged, how to remove it.
 * Never throws: anything unexpected leaves the request as it came (minus the header).
 */
export async function stageRestoreUpload(request: Request, env: StagingEnv | undefined): Promise<{ request: Request; cleanup?: () => Promise<void> }> {
  const forged = request.headers.has(RESTORE_UPLOAD_HEADER) || request.headers.has(RESTORE_SIZE_HEADER)
  const plain = forged ? withoutHeader(request) : request

  if (request.method !== 'POST' || !isRawRestoreType(request.headers.get('content-type'))) return { request: plain }
  if (new URL(request.url).pathname !== RESTORE_PATH) return { request: plain }
  // Only signed-in callers (cookie or API key) get anything written; the route checks the rest.
  if (!request.headers.has('cookie') && !request.headers.has('authorization')) return { request: plain }
  const length = Number(request.headers.get('content-length'))
  const bucket = env?.MEDIA_BUCKET
  const Fixed = (globalThis as { FixedLengthStream?: new (length: number) => TransformStream<Uint8Array, Uint8Array> }).FixedLengthStream
  if (!bucket || !Fixed || !request.body || !Number.isFinite(length) || length <= 0 || length > MAX_RESTORE_UPLOAD_BYTES) {
    return { request: plain }
  }

  const key = `${RESTORE_STAGING_PREFIX}${ulid()}.upload`
  try {
    await bucket.put(key, request.body.pipeThrough(new Fixed(length)))
  } catch (err) {
    console.error('[restore] Could not stage the upload in R2:', err)
    await bucket.delete(key).catch(() => {})
    // The body is used up; the route answers "No file uploaded".
    return { request: withoutHeader(request, undefined, true) }
  }
  return {
    request: withoutHeader(request, { [RESTORE_UPLOAD_HEADER]: key, [RESTORE_SIZE_HEADER]: String(length) }, true),
    cleanup: () => bucket.delete(key).catch((err: unknown) => {
      console.error('[restore] Could not delete the staged upload:', err)
    }),
  }
}

/** Deletes staged uploads over a day old (a Worker that died mid-restore left them). */
export async function pruneRestoreStaging(bucket: R2Bucket | undefined, now = Date.now()): Promise<number> {
  if (!bucket) return 0
  const cutoff = now - 24 * 60 * 60_000
  let removed = 0
  let cursor: string | undefined
  for (let page = 0; page < 10; page++) {
    const list = await bucket.list({ prefix: RESTORE_STAGING_PREFIX, cursor, limit: 1000 })
    const old = list.objects.filter(o => o.uploaded.getTime() < cutoff).map(o => o.key)
    if (old.length) {
      await bucket.delete(old)
      removed += old.length
    }
    if (!list.truncated) break
    cursor = list.cursor
  }
  return removed
}

/**
 * POST a form with upload progress. `$fetch` can't report bytes sent, so a 20 MB file showed
 * only a spinner (QA GAP-012). Resolves with the parsed JSON body; rejects with an Error whose
 * `data.message` is the server's message, like `$fetch`, so `getErrorMessage()` reads it.
 */
export function postFormWithProgress<T>(url: string, body: FormData, onProgress: (fraction: number) => void): Promise<T> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress(Math.min(1, e.loaded / e.total))
    }
    xhr.onload = () => {
      let parsed: unknown = null
      try { parsed = xhr.responseText ? JSON.parse(xhr.responseText) : null }
      catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300) {
        resolve(parsed as T)
        return
      }
      const message = uploadErrorMessage(parsed) ?? `Upload failed (HTTP ${xhr.status})`
      reject(Object.assign(new Error(message), { status: xhr.status, data: { message } }))
    }
    xhr.onerror = () => reject(new Error('Network error during upload — check your connection and try again.'))
    xhr.open('POST', url)
    xhr.setRequestHeader('Accept', 'application/json')
    xhr.send(body)
  })
}

/** The message in an h3 error body (`message`, or the older `statusMessage`). */
export function uploadErrorMessage(body: unknown): string | null {
  const b = body as { message?: unknown; statusMessage?: unknown } | null
  if (typeof b?.message === 'string' && b.message) return b.message
  if (typeof b?.statusMessage === 'string' && b.statusMessage) return b.statusMessage
  return null
}

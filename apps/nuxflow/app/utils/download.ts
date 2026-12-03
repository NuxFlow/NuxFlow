/**
 * Saves text made in the browser as a file (CSV exports, backup codes…). The object URL is
 * released once the download has started.
 */
export function downloadText(filename: string, text: string, type = 'text/plain;charset=utf-8'): void {
  downloadBlob(filename, new Blob([text], { type }))
}

/** Saves a Blob as a file, releasing its object URL afterwards. */
export function downloadBlob(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  // Revoked on the next tick: some browsers cancel the download if it's revoked synchronously.
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

/** MIME type for CSV downloads. */
export const CSV_MIME = 'text/csv;charset=utf-8'

/**
 * A copy of the content editor's unsaved work in this browser (content-editor audit F2).
 *
 * A new item isn't saved until Save, and autosave waits 10 s, so a crash, a closed laptop
 * or a lost connection used to lose what was typed. While the form has unsaved changes
 * the editor keeps it here; opening the item again offers it back. A successful save
 * clears it. The page password is never kept (it's a secret, and this is plain storage).
 */

const PREFIX = 'nuxflow:editor-backup:'
/** Older copies are thrown away when found. */
export const EDITOR_BACKUP_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
/** Form fields never written to the browser's storage. */
const NEVER_KEPT = new Set(['pagePassword', 'hasPassword'])

export interface EditorBackup {
  /** When it was written (ms since epoch). */
  savedAt: number
  /** The item's stored version the edits were made on; null for a new item. */
  baseVersion: number | null
  form: Record<string, unknown>
}

/** One key per site and item; a new item's per content type. */
export function editorBackupKey(host: string, itemId: string, typeSlug: string): string {
  return `${PREFIX}${host}:${itemId === 'new' ? `new:${typeSlug}` : itemId}`
}

/** The form as kept: a plain copy without secrets. */
export function backupFormData(form: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(form)) {
    if (!NEVER_KEPT.has(key)) out[key] = value
  }
  return JSON.parse(JSON.stringify(out)) as Record<string, unknown>
}

/** True when the copy holds something the form doesn't (field by field, as JSON). */
export function backupDiffers(backup: EditorBackup, form: Record<string, unknown>): boolean {
  const current = backupFormData(form)
  return Object.keys(backup.form).some(key => JSON.stringify(backup.form[key]) !== JSON.stringify(current[key]))
}

export function readEditorBackup(storage: Storage, key: string, now = Date.now()): EditorBackup | null {
  let raw: string | null
  try {
    raw = storage.getItem(key)
  }
  catch {
    return null
  }
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Partial<EditorBackup>
    if (typeof parsed.savedAt !== 'number' || !parsed.form || typeof parsed.form !== 'object') throw new Error('bad')
    if (now - parsed.savedAt > EDITOR_BACKUP_MAX_AGE_MS) throw new Error('old')
    return { savedAt: parsed.savedAt, baseVersion: typeof parsed.baseVersion === 'number' ? parsed.baseVersion : null, form: parsed.form }
  }
  catch {
    clearEditorBackup(storage, key)
    return null
  }
}

/** Writes the copy; a full or blocked storage is ignored (the server copy still exists). */
export function writeEditorBackup(storage: Storage, key: string, form: Record<string, unknown>, baseVersion: number | null, now = Date.now()): void {
  try {
    storage.setItem(key, JSON.stringify({ savedAt: now, baseVersion, form: backupFormData(form) } satisfies EditorBackup))
  }
  catch {
    // Quota or private mode: nothing to do.
  }
}

export function clearEditorBackup(storage: Storage, key: string): void {
  try {
    storage.removeItem(key)
  }
  catch {
    // Blocked storage: nothing was written either.
  }
}

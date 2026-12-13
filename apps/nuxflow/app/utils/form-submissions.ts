// Helpers for Admin → Forms → Submissions (the inbox every form shares, including the
// built-in contact form).

import { SIGNATURE_FILE_NAME, storedFormFiles, type StoredFormFile } from '#shared/lib/form-files'
import type { FormSubmissionStatus } from '#shared/lib/form-types'
import { toCsv } from '#shared/lib/csv'

export type SubmissionStatus = FormSubmissionStatus

/** The picture to show for a drawn signature, or null when the value isn't one. */
export function signatureImageUrl(submissionId: string, key: string, value: unknown): string | null {
  if (typeof value === 'string' && value.startsWith('data:image/png;base64,')) return value
  const [file] = submissionFiles(submissionId, key, value)
  return file && file.type === 'image/png' && file.name === SIGNATURE_FILE_NAME ? file.url : null
}

/** Picture types every browser shows: HEIC photos are files to download, not thumbnails. */
const THUMBNAIL_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif'])
export function isThumbnailable(file: { type?: string }): boolean {
  return THUMBNAIL_TYPES.has((file.type ?? '').toLowerCase())
}

/** Files sent in one field, each with its staff-only download link. */
export function submissionFiles(submissionId: string, key: string, value: unknown): Array<StoredFormFile & { url: string }> {
  return storedFormFiles(value).map((file, n) => ({
    ...file,
    url: `/_nuxflow/form-file/${encodeURIComponent(submissionId)}?field=${encodeURIComponent(key)}&n=${n}`,
  }))
}

export interface InboxField { id?: string; name?: string; label?: string; type?: string; options?: { label?: string; value?: string }[] }
export interface InboxSubmission {
  id: string
  createdAt: string
  status: SubmissionStatus
  data: Record<string, unknown>
}
/** `choices`: a choice field's stored values → their labels ("option_2" → "Option 2"). */
export interface SubmissionColumn { key: string; label: string; choices?: Record<string, string> }

/** A field's data key: submissions are keyed by `name`; forms imported from older
 * bundles may only carry `id` (the built-in contact form's ids equal its keys). */
function fieldKey(f: InboxField): string | undefined {
  return f.name || f.id || undefined
}

/**
 * Columns to show/export: the form's own fields in form order (labelled), then any extra
 * keys found in the submissions themselves — data saved before a field was renamed or
 * removed, or the contact form's fixed fields when its stored definition differs.
 */
export function submissionColumns(fields: InboxField[] | null | undefined, submissions: InboxSubmission[]): SubmissionColumn[] {
  const cols: SubmissionColumn[] = []
  const seen = new Set<string>()
  for (const f of fields ?? []) {
    const key = fieldKey(f)
    if (!key || seen.has(key) || f.type === 'hidden' || f.type === 'step') continue
    seen.add(key)
    // Answers are stored as the option's value; show its label instead (QA GAP-014).
    const choices = Object.fromEntries((f.options ?? [])
      .filter(o => typeof o.value === 'string' && o.value && o.label)
      .map(o => [o.value!, o.label!]))
    cols.push({ key, label: f.label || key, ...(Object.keys(choices).length ? { choices } : {}) })
  }
  for (const s of submissions) {
    for (const key of Object.keys(s.data ?? {})) {
      if (seen.has(key)) continue
      seen.add(key)
      cols.push({ key, label: keyLabel(key) })
    }
  }
  return cols
}

/** A data key with no field to name it, as a label: "subject" → "Subject", "first_name" → "First name" (QA GAP-014). */
export function keyLabel(key: string): string {
  const words = key.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').trim().toLowerCase()
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : key
}

export function displayValue(value: unknown, choices?: Record<string, string>): string {
  if (value === null || value === undefined) return ''
  if (choices && typeof value === 'string' && Object.hasOwn(choices, value)) return choices[value]!
  // A drawn signature kept as a data URL (a site with no storage) is shown as a picture
  // in the submission view; in lists and CSV it's just marked as signed.
  if (typeof value === 'string') return value.startsWith('data:image/') ? '(signed)' : value
  const files = storedFormFiles(value)
  if (files.length) return files.map(f => f.name).join(', ')
  if (Array.isArray(value)) return value.map(v => displayValue(v, choices)).join(', ')
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

// Plain addresses only: no ? & , ; : so a visitor-typed value can't add mailto
// parameters (?bcc=…) or extra recipients to the Reply link.
const EMAIL_RE = /^[^\s@<>"?&,;:]+@[^\s@<>"?&,;:.]+(?:\.[^\s@<>"?&,;:.]+)+$/

/** The submitter's email for a Reply link: an `email`-type field first, then a key named
 * like an email. Only returned when it looks like a plain address (it's visitor input). */
export function replyAddress(fields: InboxField[] | null | undefined, sub: InboxSubmission): string | null {
  const keys = [
    ...(fields ?? []).filter(f => f.type === 'email').map(fieldKey),
    'email', 'Email', 'e-mail',
  ].filter((k): k is string => Boolean(k))
  for (const key of keys) {
    const v = sub.data?.[key]
    if (typeof v === 'string' && EMAIL_RE.test(v.trim())) return v.trim()
  }
  return null
}

/** One-line preview for the list: the first two non-empty values, then a snippet of the rest. */
export function submissionPreview(columns: SubmissionColumn[], sub: InboxSubmission): { title: string; detail: string } {
  const values = columns.map(c => displayValue(sub.data?.[c.key], c.choices).trim()).filter(Boolean)
  return { title: values[0] ?? '(empty submission)', detail: values.slice(1, 3).join(' · ') }
}

/**
 * The submissions as a CSV file. Submitted values are untrusted, so every cell goes through
 * csvCell() (RFC 4180 quoting + spreadsheet-formula neutralising). This used JSON.stringify,
 * whose `\"` escapes broke every row with a quote or line break in an answer.
 */
export function submissionsToCsv(columns: SubmissionColumn[], submissions: InboxSubmission[], opts: { origin?: string } = {}): string {
  return toCsv([
    ['Submitted at', 'Status', ...columns.map(c => c.label)],
    ...submissions.map(s => [s.createdAt, s.status, ...columns.map(c => csvValue(s, c, opts.origin))]),
  ])
}

/** A cell: files (uploads, a drawn signature) as their download links when the site's address
 * is known, so the sheet leads to them — not just "signature.png" (QA GAP-014). Staff-only
 * links: they need a sign-in on this site. */
function csvValue(sub: InboxSubmission, col: SubmissionColumn, origin: string | undefined): string {
  const value = sub.data?.[col.key]
  const files = origin ? submissionFiles(sub.id, col.key, value) : []
  if (files.length) return files.map(f => `${origin!.replace(/\/$/, '')}${f.url}`).join('\n')
  return displayValue(value, col.choices)
}

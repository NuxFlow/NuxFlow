import { getHeader } from 'h3'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { formSubmissions } from '@nuxflow/db/schema'
import type { FormField, forms } from '@nuxflow/db/schema'
import { useDb } from './db'
import { waitUntil } from './cf-env'
import { moderateText } from './moderation'
import { dispatchPluginHook } from './plugin-hooks'
import { sendTemplatedEmail } from './email-template'
import { notifySiteRole, siteNotificationEmail } from './notify'
import { formValueText, publicSubmissionData, type IncomingFormFile } from './form-files'
import { EMAIL_RE } from '../../shared/lib/email'
import { formatFileSize, storedFormFiles } from '../../shared/lib/form-files'
import { hiddenFieldNames, parseShowIf } from '../../shared/lib/form-logic'
import type { PublicFormField } from '../../shared/lib/form-types'

/**
 * Checking and saving a Form Builder submission — shared by the form's own submit route and
 * by bookings that ask for an intake form (a health waiver before a class), so both apply
 * the same rules and both notify the team and plugins the same way.
 */

type FormRow = typeof forms.$inferSelect

const MAX_FIELD_VALUE_LENGTH = 10_000
// A drawn signature arrives as a PNG data URL, far longer than any typed answer.
const MAX_SIGNATURE_LENGTH = 300_000
const MAX_CHECKBOX_VALUES = 100
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** True when nothing was answered: no value, blank text, or no ticked boxes. */
function isEmptyAnswer(value: unknown): boolean {
  return value === undefined || value === null || value === false || (typeof value === 'string' && value.trim() === '') || (Array.isArray(value) && value.length === 0)
}

/** The answer's shape for its field type, or a problem to show the visitor. */
function typeProblem(field: FormField, value: unknown): string | null {
  const label = field.label || field.name
  const allowed = field.options?.length ? new Set(field.options.map(o => o.value)) : null
  switch (field.type) {
    case 'email':
      return typeof value === 'string' && EMAIL_RE.test(value.trim()) ? null : `Please enter a valid email address for "${label}".`
    case 'number':
      return Number.isFinite(typeof value === 'number' ? value : Number(String(value).trim())) ? null : `Please enter a number for "${label}".`
    case 'date':
      return typeof value === 'string' && DATE_RE.test(value) && !Number.isNaN(Date.parse(value)) ? null : `Please enter a date for "${label}".`
    case 'select':
    case 'radio':
      return !allowed || allowed.has(String(value)) ? null : `Please choose one of the listed answers for "${label}".`
    case 'checkbox':
      if (Array.isArray(value) && allowed && value.some(v => !allowed.has(String(v)))) return `Please choose from the listed answers for "${label}".`
      return null
    case 'signature':
      // A drawn signature (PNG data URL) or a typed name.
      return typeof value === 'string' && (value.startsWith('data:image/png;base64,') || (!value.startsWith('data:') && value.length <= 200)) ? null : `Please sign "${label}" again.`
    case 'consent':
      return typeof value === 'boolean' ? null : `Please confirm "${label}".`
    default:
      return null
  }
}

// This is public input — values are checked against the form's own declared fields rather
// than trusting an arbitrary record. Blocks extra keys, missing required answers and
// oversized or nested values.
function firstProblem(data: Record<string, unknown>, fields: FormField[], files: Map<string, IncomingFormFile[]>, hidden: Set<string>): string | null {
  const known = new Map(fields.map(f => [f.name, f]))
  for (const key of Object.keys(data)) {
    if (!known.has(key)) return `Unknown field: ${key}`
  }

  for (const field of fields) {
    // A step heading has no answer, and a question hidden by its condition is never
    // required — its answer, if any, is dropped (shared/lib/form-logic.ts).
    if (field.type === 'step' || hidden.has(field.name)) continue
    const value = data[field.name]
    // File fields arrive as multipart parts, never in `data`. A page cached before files
    // worked sends the bare file name (or '' when empty): '' is dropped, a name refused.
    if (field.type === 'file') {
      if (value !== undefined && value !== null && value !== '') {
        if (typeof value !== 'string') return `Invalid value for field: ${field.name}`
        return `Please reload the page and attach the file for "${field.label || field.name}" again.`
      }
      if (field.required && !files.get(field.name)?.length) return `Missing required field: ${field.name}`
      continue
    }
    // A drawn signature on a Form Builder form arrives as a PNG file part instead.
    if (field.type === 'signature' && files.get(field.name)?.length) {
      if (!isEmptyAnswer(value)) return `Please sign "${field.label || field.name}" again.`
      continue
    }
    if (field.required && isEmptyAnswer(value)) {
      return `Missing required field: ${field.label || field.name}`
    }
    if (isEmptyAnswer(value)) continue

    if (field.type === 'checkbox' && Array.isArray(value)) {
      if (value.length > MAX_CHECKBOX_VALUES) return `Too many values for field: ${field.name}`
      if (value.some(v => typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean')) {
        return `Invalid value for field: ${field.name}`
      }
      if (value.some(v => typeof v === 'string' && v.length > MAX_FIELD_VALUE_LENGTH)) {
        return `Value too long for field: ${field.name}`
      }
      const problem = typeProblem(field, value)
      if (problem) return problem
      continue
    }

    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      return `Invalid value for field: ${field.name}`
    }
    if (typeof value === 'string' && value.length > (field.type === 'signature' ? MAX_SIGNATURE_LENGTH : MAX_FIELD_VALUE_LENGTH)) {
      return `Value too long for field: ${field.name}`
    }
    const problem = typeProblem(field, value)
    if (problem) return problem
  }
  return null
}

/**
 * Checks a submission's answers against its form and returns what to keep: hidden
 * questions, step headings and file fields' leftovers dropped, and `files` trimmed to the
 * shown questions. Throws a 422 with the first problem.
 */
export function checkFormAnswers(fields: FormField[], answers: Record<string, unknown>, files: Map<string, IncomingFormFile[]> = new Map()): Record<string, unknown> {
  // "Show this field only when…": worked out from the answers as sent (files count as
  // answers), exactly as the visitor's browser did.
  const hidden = hiddenFieldNames(fields.map(f => ({ ...f, showIf: parseShowIf(f.showIf) })), { ...answers, ...Object.fromEntries(files) })
  for (const name of hidden) files.delete(name)

  const problem = firstProblem(answers, fields, files, hidden)
  if (problem) validationError(problem)

  const dropped = new Set([...hidden, ...fields.filter(f => f.type === 'file' || f.type === 'step').map(f => f.name)])
  return Object.fromEntries(Object.entries(answers).filter(([key]) => !dropped.has(key)))
}

interface FormNotificationsConfig {
  enabled?: boolean
  email?: string
  autoresponderEnabled?: boolean
  autoresponderSubject?: string
  autoresponderBody?: string
}

/**
 * Saves a checked submission (the caller has already stored any files under `id`), then in
 * the background runs the AI spam check and the `form.submitted` plugin hook, and emails the
 * form's notification address if it has one. `onInsertError` lets the caller clean up files.
 */
export async function saveFormSubmission(event: H3Event, form: FormRow, input: {
  id: string
  data: Record<string, unknown>
  storedBytes?: number
  ip?: string | null
  /** Whose answers they are, when saved later than the request that gave them. */
  userId?: string | null
  onInsertError?: () => Promise<void>
}): Promise<void> {
  const db = useDb(event)
  const { id, data } = input
  const siteId = form.siteId
  const storedBytes = input.storedBytes ?? 0

  // A signed-in visitor's answers are theirs: included in their account export and erasure.
  const userId = input.userId !== undefined
    ? input.userId
    : (await getAuthSession(event).catch(() => null))?.user.id ?? null

  try {
    await db.insert(formSubmissions).values({
      id,
      formId: form.id,
      siteId,
      userId,
      data,
      storedBytes,
      ipAddress: input.ip ?? null,
      userAgent: getHeader(event, 'user-agent') ?? null,
      status: 'new',
    })
  }
  catch (err) {
    await input.onInsertError?.()
    throw err
  }

  // In the background: the AI spam check (a content-based filter on top of Turnstile, which
  // only proves "a real browser sent this"), then — only for mail that isn't spam — the
  // `form.submitted` plugin hook and the team's notification email.
  waitUntil(event, (async () => {
    const text = Object.values(data).map(formValueText).join('\n')
    const result = await moderateText(event, text)
    if (result?.flagged) {
      await db.update(formSubmissions).set({ status: 'spam' }).where(and(eq(formSubmissions.id, id), eq(formSubmissions.siteId, siteId)))
      return
    }
    await dispatchPluginHook(event, siteId, 'form.submitted', {
      submissionId: id, formId: form.id, formSlug: form.slug, formName: form.name, data: publicSubmissionData(data),
    })
    await notifyFormSubmission(event, form, data, storedBytes)
    await sendFormAutoresponder(event, form, data)
    await notifySiteRole(event, {
      siteId,
      minRole: 'editor',
      type: 'form.submission',
      title: `New submission: ${form.name}`,
      body: 'Someone filled in the form.',
      pushUrl: `/admin/forms/${form.id}/submissions`,
      actionLabel: 'See submissions',
    }).catch(err => console.error('[forms] Team notification failed:', err))
  })().catch(err => console.error('[forms] Post-submission processing failed:', err)))
}

/**
 * Emails the form's notification address (else the site's notification address, else the
 * first admin). Answers are listed under their question labels, in the form's order.
 */
async function notifyFormSubmission(event: H3Event, form: FormRow, data: Record<string, unknown>, storedBytes: number): Promise<void> {
  const notifyConfig = form.notifications as FormNotificationsConfig | null
  if (!notifyConfig?.enabled) return
  try {
    const notifyEmail = notifyConfig.email || await siteNotificationEmail(event, form.siteId)
    if (!notifyEmail) {
      throw new Error('No notification email address is configured, and no admin users were found to use as a fallback.')
    }
    // Reply-To the submitter when the form collected an email-typed field.
    const emailField = form.fields.find(f => f.type === 'email')
    const submitterEmail = emailField ? data[emailField.name] : undefined
    const labelled = form.fields
      .filter(f => f.name in data)
      .map(f => [f.label || f.name, data[f.name]] as const)
    await sendTemplatedEmail(event, {
      to: notifyEmail,
      subject: `New submission: ${form.name}`,
      category: 'form_notification',
      ...(typeof submitterEmail === 'string' && submitterEmail.includes('@') ? { replyTo: submitterEmail } : {}),
      template: {
        heading: `New submission: ${form.name}`,
        paragraphs: labelled.map(([label, value]) => {
          const attached = storedFormFiles(value)
          if (attached.length) return `${label}: ${attached.map(f => `${f.name} (${formatFileSize(f.size)})`).join(', ')}`
          if (typeof value === 'string' && value.startsWith('data:image/')) return `${label}: (signed — open the submission to see it)`
          return `${label}: ${formValueText(value)}`
        }),
        ...(storedBytes > 0 ? { footnote: 'Files are kept on your site. Open this submission in Admin → Forms to download them.' } : {}),
      },
    })
  }
  catch (err: unknown) {
    // The submission itself already succeeded.
    console.error('Failed to send form submission notification email:', err)
  }
}

/**
 * Sends a plain-text confirmation email to the visitor when the form's autoresponder is
 * enabled. Never reflects visitor-supplied content (only the site owner's configured
 * message) and only runs after rate limiting, Turnstile, and AI spam moderation pass.
 */
async function sendFormAutoresponder(event: H3Event, form: FormRow, data: Record<string, unknown>): Promise<void> {
  const notifyConfig = form.notifications as FormNotificationsConfig | null
  if (!notifyConfig?.autoresponderEnabled) return

  const emailField = form.fields.find(f => f.type === 'email')
  const rawEmail = emailField ? data[emailField.name] : undefined
  if (typeof rawEmail !== 'string') return
  const recipient = rawEmail.trim()
  if (!recipient || recipient.length > 254 || recipient.includes(',') || !EMAIL_RE.test(recipient)) return

  try {
    const replyTo = notifyConfig.email || await siteNotificationEmail(event, form.siteId) || undefined
    const subject = notifyConfig.autoresponderSubject?.trim() || `Thanks for your message — ${form.name}`
    const rawBody = notifyConfig.autoresponderBody?.trim()
      || 'Thank you for getting in touch. We have received your message and will reply soon.'
    const paragraphs = rawBody.split(/\r?\n[ \t]*\r?\n/).map(p => p.trim()).filter(Boolean)

    await sendTemplatedEmail(event, {
      to: recipient,
      subject,
      category: 'form_autoresponder',
      ...(replyTo ? { replyTo } : {}),
      headers: {
        'Auto-Submitted': 'auto-replied',
        'X-Auto-Response-Suppress': 'All',
      },
      template: {
        heading: subject,
        paragraphs,
        footnote: 'This is an automatic confirmation that your form submission was received.',
      },
    })
  }
  catch (err: unknown) {
    console.error('Failed to send form autoresponder email:', err)
  }
}

/**
 * What a visitor's browser gets of a field: enough to render it, never the form's
 * notification settings or anything else internal.
 */
export function publicFormField(f: FormField): PublicFormField {
  return {
    id: f.id,
    type: f.type,
    label: f.label,
    name: f.name,
    placeholder: f.placeholder,
    required: f.required,
    options: f.options,
    // Only 'computed' fields need their formula on the client to render a value.
    formula: f.type === 'computed' ? f.formula : undefined,
    // Multi-step forms and conditional questions (shared/lib/form-logic.ts).
    showIf: parseShowIf(f.showIf) ?? undefined,
  }
}

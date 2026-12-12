import { getHeader, getQuery, getRequestURL, readBody } from 'h3'
import type { H3Event } from 'h3'
import type { ZodError, ZodSchema } from 'zod'

/**
 * Rejects requests whose declared `Content-Length` exceeds `maxBytes` before buffering
 * the body into Worker RAM (128 MB isolate limit).
 */
export function assertContentLength(event: H3Event, maxBytes: number, message?: string): void {
  const raw = getHeader(event, 'content-length')
  if (!raw) return
  const len = Number(raw)
  if (Number.isFinite(len) && len > maxBytes) {
    throw httpError({
      status: 413,
      message: message ?? `Request body exceeds ${Math.floor(maxBytes / (1024 * 1024))} MB limit`,
    })
  }
}

/** "forwardTo" → "Forward to", "items.0.url" → "Url". */
function fieldLabel(path: ReadonlyArray<PropertyKey>): string {
  const key = [...path].reverse().find(p => typeof p === 'string')
  if (typeof key !== 'string' || !key) return ''
  const words = key.replace(/[_-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/**
 * One readable line for the first problem, e.g. "Email: enter a full email address, like
 * name@example.com" — the toast and inline error show only the message, so a bare
 * "Validation error" never said which field was wrong (QA BUG-018). The full Zod result
 * still goes in `data` for callers that show every field.
 */
export function describeZodError(error: ZodError): string {
  const issue = error.issues[0]
  if (!issue) return 'Validation error'
  const label = fieldLabel(issue.path)
  const raw = issue as { code: string; format?: string; minimum?: unknown; origin?: string; input?: unknown }
  let problem: string
  if (raw.code === 'invalid_format' && raw.format === 'email') problem = 'enter a full email address, like name@example.com'
  else if (raw.code === 'invalid_format' && raw.format === 'url') problem = 'enter a full web address, starting with https://'
  else if (raw.code === 'invalid_type' && raw.input === undefined) problem = 'this is required'
  else if (raw.code === 'too_small' && raw.origin === 'string' && Number(raw.minimum) === 1) problem = 'this is required'
  else problem = issue.message.charAt(0).toLowerCase() + issue.message.slice(1)
  if (!label) return problem.charAt(0).toUpperCase() + problem.slice(1)
  return `${label}: ${problem}`
}

export async function parseBody<T>(event: H3Event, schema: ZodSchema<T>): Promise<T> {
  const body = await readBody(event)
  const result = schema.safeParse(body)
  if (!result.success) {
    validationError(describeZodError(result.error), result.error.flatten())
  }
  return result.data
}

export function parseQuery<T>(event: H3Event, schema: ZodSchema<T>): T {
  const query = getQuery(event)
  const result = schema.safeParse(query)
  if (!result.success) {
    validationError(describeZodError(result.error), result.error.flatten())
  }
  return result.data
}

/**
 * Validates a caller-supplied "send the browser back here afterwards" URL: http(s) only,
 * and on the same host this request arrived on. Payment providers redirect to it after
 * checkout/portal, and the free-tier checkout path hands it straight back to the client to
 * navigate to — so an unchecked value is both an open redirect and, with a `javascript:`
 * URL, a script-execution sink.
 */
export function assertSameHostReturnUrl(event: H3Event, url: string): void {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    validationError('Invalid return URL')
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    validationError('Return URL must be an http(s) URL')
  }
  if (parsed.host !== getRequestURL(event).host) {
    validationError('Return URL must be on this site')
  }
}

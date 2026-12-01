import { z } from 'zod'
import { and, eq, ne } from 'drizzle-orm'
import { forms, type FormField } from '@nuxflow/db/schema'
import type { Db } from './db'
import { conflict } from './response'

// What a form definition may hold, shared by form create and update (Admin → Forms → the
// builder). Field definitions are checked here once, so the public form route and the
// submit check never run on malformed JSON.

const FIELD_TYPES = ['text', 'email', 'textarea', 'select', 'radio', 'checkbox', 'number', 'date', 'file', 'computed', 'hidden', 'signature', 'step', 'consent'] as const

export const FORM_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

const formFieldSchema = z.object({
  id: z.string().min(1).max(100),
  type: z.enum(FIELD_TYPES),
  label: z.string().max(500),
  name: z.string().min(1).max(100).regex(/^[\w-]+$/, 'Field names may only use letters, numbers, - and _'),
  placeholder: z.string().max(1000).optional(),
  required: z.boolean().optional(),
  options: z.array(z.object({ label: z.string().max(500), value: z.string().max(500) })).max(200).optional(),
  validation: z.record(z.string(), z.unknown()).optional(),
  formula: z.string().max(2000).optional(),
  showIf: z.object({
    field: z.string().max(100),
    op: z.enum(['equals', 'not_equals', 'contains', 'filled', 'empty']),
    value: z.string().max(500).optional(),
  }).nullable().optional(),
})

export const formFieldsSchema = z.array(formFieldSchema).max(200).superRefine((fields, ctx) => {
  const seen = new Set<string>()
  for (const f of fields) {
    if (f.type === 'step') continue
    if (seen.has(f.name)) ctx.addIssue({ code: 'custom', message: `Two questions are both called "${f.name}". Give each one its own field name.` })
    seen.add(f.name)
  }
}).transform(fields => fields as FormField[])

export const formSlugSchema = z.string().min(1).max(200).regex(FORM_SLUG_RE, 'Use lower-case letters, numbers and hyphens for the form address')

// `contact` is the built-in contact form's address (api/v1/forms/contact/submit).
const RESERVED_FORM_SLUGS = new Set(['contact'])

/** Refuses a slug another form on this site already uses (the slug picks the form). */
export async function assertFormSlugAvailable(db: Db, siteId: string, slug: string, exceptId?: string): Promise<void> {
  if (RESERVED_FORM_SLUGS.has(slug)) conflict(`"${slug}" is used by the built-in contact form. Choose another address.`)
  const clash = await db.query.forms.findFirst({
    where: and(eq(forms.siteId, siteId), eq(forms.slug, slug), ...(exceptId ? [ne(forms.id, exceptId)] : [])),
    columns: { id: true },
  })
  if (clash) conflict(`Another form already uses the address "${slug}".`)
}

/** Where to send the visitor after submitting: a site path or an http(s) address. */
export const formRedirectSchema = z.union([
  z.literal(''),
  z.string().max(2048).refine(v => (v.startsWith('/') && !v.startsWith('//')) || /^https?:\/\//.test(v), 'Use a site path like /thanks or a full https:// address'),
]).nullish().transform(v => v === undefined ? undefined : (v || null))

/** Admin notification + optional submitter confirmation email settings. */
export const formNotificationsSchema = z.object({
  enabled: z.boolean().default(false),
  email: z.email().optional(),
  autoresponderEnabled: z.boolean().optional(),
  autoresponderSubject: z.string().max(200).optional(),
  autoresponderBody: z.string().max(5000).optional(),
})

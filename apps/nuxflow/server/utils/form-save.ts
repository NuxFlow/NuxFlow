import type { H3Event } from 'h3'
import { and, eq, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { forms, type FormField } from '@nuxflow/db/schema'
import type { Db } from './db'
import { buildAuditLogInsert, batchWithAudit } from './audit'
import { getFormByIdOrThrow } from './resource-queries'
import { purgeEdgeCache } from './edge-cache'
import { assertFormSlugAvailable } from './form-defs'
import { auditAction, aiAuditDetails, type AiAssist } from './ai-provenance'

// Saving a form definition (Admin → Forms → the builder, and MCP `save_form`). The callers
// check the input with form-defs.ts's schemas and the role/plan; this writes, audits and
// clears the public form's cached copy.

export interface FormInput {
  name: string
  slug: string
  fields: FormField[]
  status: 'active' | 'draft' | 'closed'
  redirectUrl?: string | null
  successMessage?: string | null
  notifications?: Record<string, unknown>
}

export async function createSiteForm(event: H3Event, db: Db, siteId: string, userId: string, body: FormInput, aiAssist?: AiAssist): Promise<{ id: string }> {
  await assertFormSlugAvailable(db, siteId, body.slug)
  const id = ulid()
  const formInsert = db.insert(forms).values({
    id,
    siteId,
    ...body,
    successMessage: body.successMessage?.trim() || null,
  })
  const auditInsert = buildAuditLogInsert(event, userId, { action: auditAction('create', aiAssist), resource: 'form', resourceId: id, after: { ...body, ...aiAuditDetails(aiAssist) } })
  await batchWithAudit(db, [formInsert], auditInsert)
  return { id }
}

export async function updateSiteForm(event: H3Event, db: Db, siteId: string, userId: string, formIdentifier: string, body: Partial<FormInput>, aiAssist?: AiAssist): Promise<{ id: string }> {
  const existing = await getFormByIdOrThrow(db, siteId, formIdentifier)
  if (body.slug !== undefined && body.slug !== existing.slug) await assertFormSlugAvailable(db, siteId, body.slug, existing.id)

  const update = db.update(forms)
    .set({
      ...body,
      ...(body.successMessage !== undefined ? { successMessage: body.successMessage?.trim() || null } : {}),
      updatedAt: sql`(datetime('now'))`,
    })
    .where(and(eq(forms.id, existing.id), eq(forms.siteId, siteId)))

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: auditAction('update', aiAssist), resource: 'form', resourceId: existing.id, before: existing, after: { ...body, ...aiAuditDetails(aiAssist) },
  })
  await batchWithAudit(db, [update], auditInsert)

  // The public form route (api/public/forms/[formIdentifier].get.ts) is edge-cached by
  // slug: purge the old slug's entry, plus the new one if the slug itself changed.
  const purgeSlugs = new Set([existing.slug, ...(body.slug ? [body.slug] : [])])
  await purgeEdgeCache(event, [...purgeSlugs].map(slug => `/api/public/forms/${slug}`))
  return { id: existing.id }
}

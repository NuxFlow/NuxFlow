import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { contentTypes } from '@nuxflow/db/schema'
import type { Db } from './db'
import { writeAuditLog } from './audit'
import { conflict, notFound, validationError } from './response'
import { purgeAllPublicPages } from './edge-cache'
import { waitUntil } from './cf-env'
import { auditAction, aiAuditDetails, type AiAssist } from './ai-provenance'
import { fieldDefsProblem, parseFieldDefs } from '../../shared/lib/custom-fields'
import { startEditorFor } from '../../shared/lib/content-type-types'

// Making and changing content types (Admin → Content types, and MCP `save_content_type`).
// The callers check the role (admin) and the `developer` plan feature.

export const CONTENT_TYPE_SLUG_RE = /^[a-z][a-z0-9-]{0,39}$/

export async function createContentType(event: H3Event, db: Db, siteId: string, userId: string, input: { name: string; singularName: string; slug: string }, aiAssist?: AiAssist): Promise<{ id: string }> {
  if (!CONTENT_TYPE_SLUG_RE.test(input.slug)) throw validationError('Use lower-case letters, numbers and hyphens, e.g. property')
  // "all" names every type at once in the content list (GET /api/v1/content?type=all).
  if (input.slug === 'all') throw validationError('"all" is kept for the list of every type. Choose another key.')
  const taken = await db.query.contentTypes.findFirst({ where: and(eq(contentTypes.siteId, siteId), eq(contentTypes.slug, input.slug)), columns: { id: true } })
  if (taken) throw conflict('There is already a content type with that key.')
  const id = ulid()
  await db.insert(contentTypes).values({
    id,
    siteId,
    slug: input.slug,
    name: input.name,
    singularName: input.singularName,
    icon: 'i-lucide-layout-list',
    isBuiltIn: false,
    hasRevisions: true,
    hasComments: false,
    schema: { fields: [] },
  })
  await writeAuditLog(event, userId, { action: auditAction('create', aiAssist), resource: 'content_type', resourceId: id, after: { slug: input.slug, name: input.name, ...aiAuditDetails(aiAssist) } })
  return { id }
}

export interface ContentTypeChanges {
  name?: string
  singularName?: string
  hasComments?: boolean
  /** The whole field list; removing a field leaves values already saved on items alone. */
  fields?: unknown[]
  startEditor?: 'canvas' | 'text'
}

/** Returns the fields changed (none = nothing written). */
export async function updateContentType(event: H3Event, db: Db, siteId: string, userId: string, id: string, body: ContentTypeChanges, aiAssist?: AiAssist): Promise<string[]> {
  const scope = and(eq(contentTypes.id, id), eq(contentTypes.siteId, siteId))
  const type = await db.query.contentTypes.findFirst({ where: scope })
  if (!type) throw notFound('Content type not found')

  const update: Partial<typeof contentTypes.$inferInsert> = {}
  if (body.name) update.name = body.name
  if (body.singularName) update.singularName = body.singularName
  if (body.hasComments !== undefined && body.hasComments !== type.hasComments) update.hasComments = body.hasComments
  if (body.fields) {
    const problem = fieldDefsProblem(body.fields)
    if (problem) throw validationError(problem)
    update.schema = { ...(type.schema ?? {}), fields: parseFieldDefs({ fields: body.fields }) }
  }
  if (body.startEditor && body.startEditor !== startEditorFor(type.slug, type.schema)) {
    update.schema = { ...(update.schema ?? type.schema ?? {}), startEditor: body.startEditor }
  }
  const changed = Object.keys(update)
  if (!changed.length) return []
  await db.update(contentTypes).set(update).where(scope)
  await writeAuditLog(event, userId, { action: auditAction('update', aiAssist), resource: 'content_type', resourceId: type.id, after: { ...update, ...aiAuditDetails(aiAssist) } })
  // Every page of this type lists its details.
  waitUntil(event, purgeAllPublicPages(event, siteId).catch(err => console.error('[content-types] Cache purge failed:', err)))
  return changed
}

import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { and, eq } from 'drizzle-orm'
import { contentItems, contentTypes } from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'
import { requirePlanFeature } from '../../../utils/hosting-plans'
import { writeAuditLog } from '../../../utils/audit'
import { conflict, created, forbidden, notFound } from '../../../utils/response'
import { CONTENT_TYPE_SLUG_RE, createContentType, updateContentType } from '../../../utils/content-type-admin'

// Admin → Content types. One POST with an `action`, not a route per action: each new route
// address adds to the generated route types, and one more tipped `nuxt typecheck` into
// TS2589 (CLAUDE.md, the same reason the Starter sites API is a single POST).
const bodySchema = z.discriminatedUnion('action', [
  // A new kind of content (properties, menu items, team members) with its own fields.
  z.object({
    action: z.literal('create'),
    name: z.string().trim().min(1, 'Give it a name, e.g. Properties').max(60),
    singularName: z.string().trim().min(1, 'Give one of them a name, e.g. Property').max(60),
    slug: z.string().trim().regex(CONTENT_TYPE_SLUG_RE, 'Use lower-case letters, numbers and hyphens, e.g. property'),
  }),
  // Renames a type or changes its fields. Removing a field leaves the values already saved
  // on items alone (they stop showing); adding it back brings them back.
  z.object({
    action: z.literal('update'),
    id: z.string().min(1),
    name: z.string().trim().min(1).max(60).optional(),
    singularName: z.string().trim().min(1).max(60).optional(),
    hasComments: z.boolean().optional(),
    fields: z.array(z.unknown()).optional(),
    startEditor: z.enum(['canvas', 'text']).optional(),
  }),
  // Deletes a type the site made, once nothing uses it (items cascade from their type).
  z.object({ action: z.literal('delete'), id: z.string().min(1) }),
])

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  await requirePlanFeature(event, 'developer')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const body = await parseBody(event, bodySchema)

  if (body.action === 'create') {
    return created(event, await createContentType(event, db, siteId, userId, body))
  }

  if (body.action === 'update') {
    const { action: _action, id, ...changes } = body
    await updateContentType(event, db, siteId, userId, id, changes)
    return { success: true }
  }

  const scope = and(eq(contentTypes.id, body.id), eq(contentTypes.siteId, siteId))
  const type = await db.query.contentTypes.findFirst({ where: scope })
  if (!type) throw notFound('Content type not found')

  // Deletes a type the site made, once nothing uses it.
  if (type.isBuiltIn) throw forbidden('Built-in content types can\'t be deleted.')
  const used = await db.query.contentItems.findFirst({ where: and(eq(contentItems.siteId, siteId), eq(contentItems.typeId, type.id)), columns: { id: true } })
  if (used) throw conflict(`This type still has ${type.name.toLowerCase()}. Delete them first.`)
  await db.delete(contentTypes).where(scope)
  await writeAuditLog(event, userId, { action: 'delete', resource: 'content_type', resourceId: type.id, before: { slug: type.slug, name: type.name } })
  return { success: true }
})

import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../utils/db'
import { requireRole, roleAtLeast } from '../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../utils/audit'
import { getMediaByIdOrThrow } from '../../../utils/resource-queries'
import { media, mediaFolders } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { scopedById } from '../../../utils/db-helpers'
import { requireSiteId } from '../../../utils/site-context'

const bodySchema = z.object({
  originalName: z.string().trim().min(1).max(255).optional(),
  altText: z.string().max(500).nullable().optional(),
  caption: z.string().max(1000).nullable().optional(),
  folderId: z.string().nullable().optional(),
  focalX: z.number().int().min(0).max(100).nullable().optional(),
  focalY: z.number().int().min(0).max(100).nullable().optional(),
})

export default defineEventHandler(async (event) => {
  const { userId, role } = await requireRole(event, 'author')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const body = await parseBody(event, bodySchema)

  const existing = await getMediaByIdOrThrow(db, siteId, id)
  // An author describes their own uploads; other people's files are an editor's to change
  // (the same rule as content items: canEditContentItem()).
  if (!roleAtLeast(role, 'editor') && existing.uploadedBy !== userId) {
    forbidden('Only an editor can change files someone else uploaded')
  }

  if (body.folderId) {
    const folder = await db.query.mediaFolders.findFirst({
      where: and(eq(mediaFolders.id, body.folderId), eq(mediaFolders.siteId, siteId)),
      columns: { id: true },
    })
    if (!folder) throw notFound('Folder not found')
  }

  const mediaUpdate = db.update(media).set(body).where(scopedById(media.id, id, media.siteId, siteId))

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'update',
    resource: 'media',
    resourceId: id,
    before: { originalName: existing.originalName, altText: existing.altText, caption: existing.caption, folderId: existing.folderId, focalX: existing.focalX, focalY: existing.focalY },
    after: body,
  })
  await batchWithAudit(db, [mediaUpdate], auditInsert)

  return { id }
})

import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { ulid } from 'ulid'
import { contentRevisions } from '@nuxflow/db/schema'
import { useDb } from '../../../../utils/db'
import { requireRole, assertCanEditContentItem } from '../../../../utils/permissions'
import { getContentItemOrThrow } from '../../../../utils/content-queries'
import { requireSiteId } from '../../../../utils/site-context'
import { getContentTermIds } from '../../../../utils/taxonomy'
import { buildRevisionSnapshot } from '../../../../utils/revisions'
import { buildAuditLogInsert, batchWithAudit } from '../../../../utils/audit'
import { created } from '../../../../utils/response'

const bodySchema = z.object({
  summary: z.string().trim().min(1).max(200),
})

/**
 * Creates an explicit named milestone checkpoint of the item's current saved state
 * (e.g. "Before summer promo changes").
 */
export default defineEventHandler(async (event) => {
  const { userId, role } = await requireRole(event, 'author')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const { summary } = await parseBody(event, bodySchema)

  const existing = await getContentItemOrThrow(db, siteId, id, 'Content item not found')
  assertCanEditContentItem(role, userId, existing)

  const termIds = await getContentTermIds(db, id)
  const snapshot = buildRevisionSnapshot(existing, termIds)
  const revisionId = ulid()

  const insert = db.insert(contentRevisions).values({
    id: revisionId,
    itemId: id,
    authorId: userId,
    title: existing.title,
    content: existing.content,
    summary,
    kind: 'milestone',
    snapshot,
  })
  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'create',
    resource: 'content_revision',
    resourceId: revisionId,
    after: { itemId: id, summary },
  })
  await batchWithAudit(db, [insert], auditInsert)

  return created(event, { id: revisionId, summary, kind: 'milestone' as const })
})

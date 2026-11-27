import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { and, desc, eq } from 'drizzle-orm'
import { canvasTemplates } from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'
import { requireAuth } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'
import { parseQuery } from '../../../utils/validate'

const querySchema = z.object({
  kind: z.enum(['section', 'global', 'page_template']).optional(),
})

export default defineEventHandler(async (event) => {
  await requireAuth(event)
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const { kind } = parseQuery(event, querySchema)

  const where = kind
    ? and(eq(canvasTemplates.siteId, siteId), eq(canvasTemplates.kind, kind))
    : eq(canvasTemplates.siteId, siteId)

  const templates = await db.select({
    id: canvasTemplates.id,
    name: canvasTemplates.name,
    description: canvasTemplates.description,
    kind: canvasTemplates.kind,
    blocks: canvasTemplates.blocks,
    createdAt: canvasTemplates.createdAt,
    updatedAt: canvasTemplates.updatedAt,
  })
    .from(canvasTemplates)
    .where(where)
    .orderBy(desc(canvasTemplates.updatedAt), desc(canvasTemplates.id))
    .limit(200)

  return { templates }
})

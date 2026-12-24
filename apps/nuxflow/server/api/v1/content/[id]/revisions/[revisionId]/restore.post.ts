import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../../../../utils/db'
import { requireRole } from '../../../../../../utils/permissions'
import { parseBody } from '../../../../../../utils/validate'
import { requireSiteId } from '../../../../../../utils/site-context'
import { restoreContentRevision } from '../../../../../../utils/revision-restore'

const bodySchema = z.object({
  /** 'full' restores title, body, SEO, excerpt, settings, custom fields & tags; 'content' restores title & body only. */
  scope: z.enum(['full', 'content']).default('full'),
}).optional()

/** Restores an earlier revision: see server/utils/revision-restore.ts. */
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const siteId = requireSiteId(event)
  // A bad scope is a validation error, never a silent fall-back to 'full' (the most destructive option).
  const scope = (await parseBody(event, bodySchema))?.scope ?? 'full'
  return restoreContentRevision(event, useDb(event), {
    siteId,
    itemId: getRouterParam(event, 'id')!,
    revisionId: getRouterParam(event, 'revisionId')!,
    userId,
    scope,
  })
})

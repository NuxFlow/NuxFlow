import { defineEventHandler, setHeader } from 'h3'
import { z } from 'zod'
import { useDb } from '../../utils/db'
import { findLinkIdeas } from '../../utils/link-ideas'
import { requireRole } from '../../utils/permissions'
import { requireSiteId } from '../../utils/site-context'
import { parseQuery } from '../../utils/validate'

// Internal-link ideas for the editor's SEO panel (server/utils/link-ideas.ts). Anyone who
// can edit content (author+); read-only. Not under /api: another typed API route address
// trips TS2589.
const querySchema = z.object({
  item: z.string().min(1).max(40),
  // The focus keyword as typed (maybe not saved yet); blank = the saved one, else the title.
  topic: z.string().max(200).optional(),
})

export default defineEventHandler(async (event) => {
  const siteId = requireSiteId(event)
  await requireRole(event, 'author')
  const { item, topic } = parseQuery(event, querySchema)
  setHeader(event, 'Cache-Control', 'private, no-store')
  return findLinkIdeas(useDb(event), siteId, item, topic)
})

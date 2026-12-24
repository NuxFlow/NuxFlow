import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { useDb } from '../../utils/db'
import { requireRole } from '../../utils/permissions'
import { parsePagination } from '../../utils/pagination'
import { requireSiteId } from '../../utils/site-context'
import { parseQuery } from '../../utils/validate'
import { listAuditLogEntries } from '../../utils/audit-log-list'

const querySchema = z.looseObject({
  // Filter by what changed (content, settings, user…) — the resource names written by
  // writeAuditLog(), checked as plain words. Anything else is ignored.
  resource: z.string().regex(/^[a-z_]{1,40}$/).optional().catch(undefined),
})

export default defineEventHandler(async (event) => {
  await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const query = parseQuery(event, querySchema)
  const { page, limit, offset } = parsePagination(query, 200)
  const logs = await listAuditLogEntries(useDb(event), siteId, { resource: query.resource, limit, offset })
  return { logs, page, limit }
})

import { defineEventHandler } from 'h3'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'
import { runSeoAudit } from '../../../utils/seo-audit-run'

/** Admin → SEO → Audit (the checks are in seo-audit-run.ts, shared with MCP get_seo_audit). */
export default defineEventHandler(async (event) => {
  await requireRole(event, 'editor')
  return runSeoAudit(event, useDb(event), requireSiteId(event))
})

import { defineEventHandler, readBody } from 'h3'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { writeAuditLog } from '../../../utils/audit'
import { created } from '../../../utils/response'
import { redirectRuleSchema, saveRedirect } from '../../../utils/redirects'
import { clearNotFoundLogs, dismissNotFoundPath } from '../../../utils/not-found-log'
import { requireSiteId } from '../../../utils/site-context'

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)

  // Dismissing / clearing 404 log entries shares POST /api/v1/redirects to avoid adding a
  // new typed route under /api (Nitro TS2589 ceiling).
  const raw = await readBody<Record<string, unknown> | null>(event)
  if (raw && typeof raw === 'object' && raw.action === 'dismiss-404' && typeof raw.path === 'string') {
    await dismissNotFoundPath(db, siteId, raw.path)
    return { ok: true }
  }
  if (raw && typeof raw === 'object' && raw.action === 'clear-404') {
    await clearNotFoundLogs(db, siteId)
    return { ok: true }
  }

  const parsed = redirectRuleSchema.safeParse(raw)
  if (!parsed.success) validationError(parsed.error.issues[0]?.message ?? 'Invalid redirect')

  const saved = await saveRedirect(db, siteId, parsed.data, { overwrite: false })
  if (saved.action === 'unchanged') conflict(`A redirect from "${saved.from}" already exists — edit it instead`)

  // Once a missing path has a redirect, drop it from the 404 log.
  await dismissNotFoundPath(db, siteId, saved.from)

  await writeAuditLog(event, userId, {
    action: 'create',
    resource: 'redirect',
    resourceId: saved.id,
    after: { from: saved.from, to: saved.to, statusCode: saved.statusCode },
  })

  return created(event, { id: saved.id })
})

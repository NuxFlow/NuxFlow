import { getHeader } from 'h3'
import { useDb } from './db'
import type { Db } from './db'
import { auditLogs } from '@nuxflow/db/schema'
import { ulid } from 'ulid'
import type { H3Event } from 'h3'
import type { BatchItem } from 'drizzle-orm/batch'
import { getClientIp } from './client-ip'

interface AuditOptions {
  action: string
  resource: string
  resourceId?: string
  before?: unknown
  after?: unknown
}

// Returns the unexecuted insert query so callers can fold it into a db.batch()
// alongside the primary write, instead of paying a separate D1 round trip for
// the audit row. Returns null when there's no site in context (nothing to batch).
//
// `userId` accepts `null` for system/automated mutations with no acting user (e.g. a
// payment provider's webhook changing subscription state) — `auditLogs.userId` is a
// nullable FK (`onDelete: 'set null'`), so `null` is the honest attribution rather than
// a fabricated sentinel user.
export function buildAuditLogInsert(event: H3Event, userId: string | null, opts: AuditOptions) {
  const siteId = event.context.siteId
  if (!siteId) return null

  const impersonatedBy = event.context.impersonatedBy ?? null
  const mcp = mcpAuditMark(event.context.mcpTool, opts.after)
  const extra = { ...(impersonatedBy ? { impersonatedBy } : {}), ...mcp.after }
  const after = Object.keys(extra).length
    ? (opts.after && typeof opts.after === 'object' && !Array.isArray(opts.after)
        ? { ...(opts.after as Record<string, unknown>), ...extra }
        : { ...(opts.after === undefined ? {} : { value: opts.after }), ...extra })
    : opts.after

  const db = useDb(event)
  return db.insert(auditLogs).values({
    id: ulid(),
    siteId,
    userId,
    action: mcp.tool && !opts.action.startsWith('ai_assisted_') ? `ai_assisted_${opts.action}` : opts.action,
    resource: opts.resource,
    resourceId: opts.resourceId,
    before: opts.before,
    after,
    ipAddress: getClientIp(event) ?? null,
    userAgent: getHeader(event, 'user-agent') ?? null,
  })
}

/**
 * Every write an agent makes over MCP is recorded as AI-assisted (plan 25, B3), whichever
 * shared helper writes the audit row — so the Audit log shows which changes came from an
 * agent. A tool that already sent its own `aiAssist` (with the agent's summary) keeps it.
 */
function mcpAuditMark(tool: string | undefined, after: unknown): { tool?: string; after: Record<string, unknown> } {
  if (!tool) return { after: {} }
  const has = after && typeof after === 'object' && !Array.isArray(after) && 'aiAssist' in after
  return { tool, after: has ? {} : { aiAssist: { kind: 'mcp', instruction: '', summary: `Through the "${tool}" tool`, approvedAt: new Date().toISOString() } } }
}

export async function writeAuditLog(event: H3Event, userId: string | null, opts: AuditOptions) {
  const insert = buildAuditLogInsert(event, userId, opts)
  if (insert) await insert
}

// Folds the audit-log insert (possibly null, when there's no site in context) into the
// same db.batch() as the primary write(s) instead of every mutation route repeating the
// `auditInsert ? [...writes, auditInsert] : writes` ternary by hand.
//
// `writes` is a plain readonly array (not a non-empty tuple) so callers can build it from
// a variable-length source — e.g. a registry-driven redaction batch (see
// @nuxflow/db/queries's buildGdprRedactionStatements()) spread alongside a fixed
// statement — without fighting TypeScript's tuple inference over a spread. The emptiness
// guarantee moves to a runtime check instead: `db.batch([])` is always a caller bug (there
// would be nothing to batch), never a legitimate call, so it fails loudly here rather than
// silently doing nothing.
export async function batchWithAudit(
  db: Db,
  writes: readonly BatchItem<'sqlite'>[],
  auditInsert: ReturnType<typeof buildAuditLogInsert>,
): Promise<void> {
  if (writes.length === 0) throw new Error('batchWithAudit: writes must not be empty')
  const all = (auditInsert ? [...writes, auditInsert] : writes) as [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]]
  await db.batch(all)
}

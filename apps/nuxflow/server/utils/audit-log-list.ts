import { and, desc, eq, gte, inArray } from 'drizzle-orm'
import { auditLogs, users } from '@nuxflow/db/schema'
import type { Db } from './db'
import { chunk } from '../../shared/lib/array'
import { IN_LIST_CHUNK } from './db-helpers'
import type { AuditLogEntry } from '../../shared/lib/site-admin-types'

// The audit log as Settings → Audit log shows it (GET /api/v1/audit-log, and MCP
// `get_audit_log`): who did what, when, and whether AI helped. Never the before/after
// snapshots, which can be whole pages of content.

export async function listAuditLogEntries(db: Db, siteId: string, opts: { resource?: string; since?: string; limit: number; offset: number }): Promise<AuditLogEntry[]> {
  // No COUNT(*): the audit log has no natural upper bound and grows forever. Callers infer
  // "more pages exist" from a full page coming back.
  const logs = await db.query.auditLogs.findMany({
    where: and(
      eq(auditLogs.siteId, siteId),
      opts.resource ? eq(auditLogs.resource, opts.resource) : undefined,
      opts.since ? gte(auditLogs.createdAt, opts.since) : undefined,
    ),
    // Ids break ties: several entries can share a second, and paging needs one order.
    orderBy: [desc(auditLogs.createdAt), desc(auditLogs.id)],
    limit: opts.limit,
    offset: opts.offset,
  })

  // Names, not ids, for who did what.
  const userIds = [...new Set(logs.map(l => l.userId).filter((x): x is string => Boolean(x)))]
  const names = new Map<string, string>()
  for (const ids of chunk(userIds, IN_LIST_CHUNK)) {
    for (const u of await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))) names.set(u.id, u.name)
  }

  return logs.map(l => ({
    id: l.id,
    action: l.action,
    resource: l.resource,
    resourceId: l.resourceId,
    userId: l.userId,
    userName: l.userId ? (names.get(l.userId) ?? null) : null,
    createdAt: l.createdAt,
    aiAssist: readAiAssist(l.after),
    ...(l.resource === 'settings' ? { settingKeys: readSettingKeys(l.after) } : {}),
  }))
}

/** The setting names the settings PATCH records (`after.keys`); at most 50, names only. */
function readSettingKeys(after: unknown): string[] {
  const keys = after && typeof after === 'object' ? (after as { keys?: unknown }).keys : null
  return Array.isArray(keys) ? keys.filter((k): k is string => typeof k === 'string').slice(0, 50) : []
}

function readAiAssist(after: unknown): AuditLogEntry['aiAssist'] {
  const a = after && typeof after === 'object' ? (after as { aiAssist?: unknown }).aiAssist : null
  if (!a || typeof a !== 'object') return null
  const { kind, instruction, summary } = a as Record<string, unknown>
  return { kind: String(kind ?? ''), instruction: String(instruction ?? ''), summary: String(summary ?? '') }
}

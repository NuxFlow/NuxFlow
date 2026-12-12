import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { useDb } from '../../utils/db'
import { requireRole } from '../../utils/permissions'
import { parsePagination } from '../../utils/pagination'
import { auditLogs, users } from '@nuxflow/db/schema'
import { and, eq, desc, inArray } from 'drizzle-orm'
import { chunk } from '../../../shared/lib/array'
import { IN_LIST_CHUNK } from '../../utils/db-helpers'
import { requireSiteId } from '../../utils/site-context'
import type { AuditLogEntry } from '../../../shared/lib/site-admin-types'
import { parseQuery } from '../../utils/validate'

const querySchema = z.looseObject({
  // Filter by what changed (content, settings, user…) — the resource names written by
  // writeAuditLog(), checked as plain words. Anything else is ignored.
  resource: z.string().regex(/^[a-z_]{1,40}$/).optional().catch(undefined),
})

export default defineEventHandler(async (event) => {
  await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const query = parseQuery(event, querySchema)
  const { page, limit, offset } = parsePagination(query, 200)
  const resource = query.resource

  // No COUNT(*) here (unlike content/index.get.ts) — the audit log has no natural
  // upper bound and grows forever, so counting the whole table on every page load
  // would only get more expensive over the site's lifetime for no real benefit. The
  // client instead infers "more pages exist" from getting a full page back, same as
  // admin/content/index.vue's own load-more pattern.
  const logs = await db.query.auditLogs.findMany({
    where: and(eq(auditLogs.siteId, siteId), resource ? eq(auditLogs.resource, resource) : undefined),
    // Ids break ties: several entries can share a second, and paging needs one order.
    orderBy: [desc(auditLogs.createdAt), desc(auditLogs.id)],
    limit,
    offset,
  })

  // Names, not ids, for who did what.
  const userIds = [...new Set(logs.map(l => l.userId).filter((x): x is string => Boolean(x)))]
  const names = new Map<string, string>()
  for (const ids of chunk(userIds, IN_LIST_CHUNK)) {
    for (const u of await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))) names.set(u.id, u.name)
  }

  // Only what the page shows — before/after snapshots can be whole pages of content.
  const entries: AuditLogEntry[] = logs.map(l => ({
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
  return { logs: entries, page, limit }
})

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

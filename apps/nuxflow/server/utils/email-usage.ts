import { and, desc, eq, gte, like, or, sql } from 'drizzle-orm'
import { emailLog, sites } from '@nuxflow/db/schema'
import type { Db } from './db'
import type { EmailFailure, EmailLogEntry, SiteEmailUsage } from '../../shared/lib/super-admin-types'

export interface LocalEmailUsageQuery {
  status?: 'all' | 'sent' | 'failed'
  siteId?: string
  q?: string
  limit?: number
  offset?: number
}

export interface LocalEmailUsageResult {
  sites: SiteEmailUsage[]
  recentFailures: EmailFailure[]
  logs: EmailLogEntry[]
  total: number
}

/**
 * Queries this Worker's own D1 `email_log` over the last 30 days. Shared by
 * `GET /api/v1/admin/email-usage` (control plane) and `poolEmailUsage()` (member pools).
 */
export async function queryLocalEmailUsage(db: Db, query: LocalEmailUsageQuery): Promise<LocalEmailUsageResult> {
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200)
  const offset = Math.max(query.offset ?? 0, 0)
  const status = query.status ?? 'all'

  const since30 = new Date(Date.now() - 30 * 86_400_000).toISOString().replace('T', ' ').slice(0, 19)
  const since1 = new Date(Date.now() - 86_400_000).toISOString().replace('T', ' ').slice(0, 19)

  const logConditions = [gte(emailLog.createdAt, since30)]
  if (status !== 'all') logConditions.push(eq(emailLog.status, status))
  if (query.siteId) logConditions.push(eq(emailLog.siteId, query.siteId))
  const q = query.q?.trim().replace(/[%_]/g, '')
  if (q) {
    const term = `%${q}%`
    logConditions.push(or(
      like(emailLog.toAddress, term),
      like(emailLog.subject, term),
      like(emailLog.category, term),
      like(emailLog.error, term),
    )!)
  }
  const logWhere = and(...logConditions)

  const [perSite, recentFailures, logs, [totalRow]] = await Promise.all([
    db.select({
      siteId: emailLog.siteId,
      siteName: sites.name,
      domain: sites.domain,
      sent30d: sql<number>`sum(case when ${emailLog.status} = 'sent' then 1 else 0 end)`,
      failed30d: sql<number>`sum(case when ${emailLog.status} = 'failed' then 1 else 0 end)`,
      sent24h: sql<number>`sum(case when ${emailLog.status} = 'sent' and ${emailLog.createdAt} >= ${since1} then 1 else 0 end)`,
      cloudflare30d: sql<number>`sum(case when ${emailLog.provider} = 'cloudflare' and ${emailLog.status} = 'sent' then 1 else 0 end)`,
    })
      .from(emailLog)
      .leftJoin(sites, eq(sites.id, emailLog.siteId))
      .where(gte(emailLog.createdAt, since30))
      .groupBy(emailLog.siteId, sites.name, sites.domain)
      .orderBy(desc(sql`count(*)`)),
    db.select({
      id: emailLog.id,
      siteName: sites.name,
      toAddress: emailLog.toAddress,
      subject: emailLog.subject,
      category: emailLog.category,
      provider: emailLog.provider,
      error: emailLog.error,
      createdAt: emailLog.createdAt,
    })
      .from(emailLog)
      .leftJoin(sites, eq(sites.id, emailLog.siteId))
      .where(and(eq(emailLog.status, 'failed'), gte(emailLog.createdAt, since30)))
      .orderBy(desc(emailLog.createdAt))
      .limit(50),
    db.select({
      id: emailLog.id,
      siteId: emailLog.siteId,
      siteName: sites.name,
      toAddress: emailLog.toAddress,
      subject: emailLog.subject,
      category: emailLog.category,
      provider: emailLog.provider,
      status: emailLog.status,
      error: emailLog.error,
      createdAt: emailLog.createdAt,
    })
      .from(emailLog)
      .leftJoin(sites, eq(sites.id, emailLog.siteId))
      .where(logWhere)
      .orderBy(desc(emailLog.createdAt))
      .limit(limit)
      .offset(offset),
    db.select({ n: sql<number>`count(*)` }).from(emailLog).where(logWhere),
  ])

  return {
    sites: perSite.map(r => ({
      ...r,
      sent30d: Number(r.sent30d ?? 0),
      failed30d: Number(r.failed30d ?? 0),
      sent24h: Number(r.sent24h ?? 0),
      cloudflare30d: Number(r.cloudflare30d ?? 0),
    })),
    recentFailures,
    logs,
    total: Number(totalRow?.n ?? 0),
  }
}

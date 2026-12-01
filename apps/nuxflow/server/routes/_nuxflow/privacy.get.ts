import { defineEventHandler, setResponseHeader } from 'h3'
import { z } from 'zod'
import { and, desc, eq, sql } from 'drizzle-orm'
import { consentLogs, contentItems, contentTypes } from '@nuxflow/db/schema'
import { useDb } from '../../utils/db'
import { requireRole } from '../../utils/permissions'
import { requireSiteId } from '../../utils/site-context'
import { parseQuery } from '../../utils/validate'
import { parsePagination } from '../../utils/pagination'
import { lookupSubjectByEmail } from '../../utils/gdpr-dsar'
import { csvField } from '../../utils/mailing-list'
import { badRequest } from '../../utils/response'

const querySchema = z.object({
  action: z.enum(['consent-logs', 'dsar-lookup', 'dsar-export', 'policy-status']),
  email: z.string().trim().max(254).optional(),
  page: z.string().optional(),
  limit: z.string().optional(),
  format: z.enum(['json', 'csv']).optional(),
})

export default defineEventHandler(async (event) => {
  await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const q = parseQuery(event, querySchema)

  if (q.action === 'consent-logs') {
    if (q.format === 'csv') {
      const rows = await db.select({
        id: consentLogs.id,
        analytics: consentLogs.analytics,
        marketing: consentLogs.marketing,
        consentId: consentLogs.consentId,
        policyVersion: consentLogs.policyVersion,
        createdAt: consentLogs.createdAt,
      }).from(consentLogs)
        .where(eq(consentLogs.siteId, siteId))
        .orderBy(desc(consentLogs.createdAt))
        .limit(5000)

      const header = ['id', 'created_at', 'analytics', 'marketing', 'policy_version', 'consent_id'].join(',')
      const lines = rows.map(r => [
        csvField(r.id),
        csvField(r.createdAt),
        csvField(r.analytics ? 'true' : 'false'),
        csvField(r.marketing ? 'true' : 'false'),
        csvField(r.policyVersion),
        csvField(r.consentId),
      ].join(','))
      setResponseHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
      setResponseHeader(event, 'Content-Disposition', `attachment; filename="consent-logs-${new Date().toISOString().slice(0, 10)}.csv"`)
      return [header, ...lines].join('\n')
    }

    const { page, limit, offset } = parsePagination(q, 25, 100)
    const [rows, [summary]] = await Promise.all([
      db.select({
        id: consentLogs.id,
        analytics: consentLogs.analytics,
        marketing: consentLogs.marketing,
        consentId: consentLogs.consentId,
        policyVersion: consentLogs.policyVersion,
        createdAt: consentLogs.createdAt,
      }).from(consentLogs)
        .where(eq(consentLogs.siteId, siteId))
        .orderBy(desc(consentLogs.createdAt))
        .limit(limit)
        .offset(offset),
      db.select({
        total: sql<number>`count(*)`,
        acceptedAll: sql<number>`coalesce(sum(case when ${consentLogs.analytics} = 1 and ${consentLogs.marketing} = 1 then 1 else 0 end), 0)`,
        analyticsOnly: sql<number>`coalesce(sum(case when ${consentLogs.analytics} = 1 and ${consentLogs.marketing} = 0 then 1 else 0 end), 0)`,
        marketingOnly: sql<number>`coalesce(sum(case when ${consentLogs.analytics} = 0 and ${consentLogs.marketing} = 1 then 1 else 0 end), 0)`,
        rejectedAll: sql<number>`coalesce(sum(case when ${consentLogs.analytics} = 0 and ${consentLogs.marketing} = 0 then 1 else 0 end), 0)`,
      }).from(consentLogs).where(eq(consentLogs.siteId, siteId)),
    ])
    return {
      logs: rows,
      total: Number(summary?.total ?? 0),
      page,
      limit,
      summary: {
        total: Number(summary?.total ?? 0),
        acceptedAll: Number(summary?.acceptedAll ?? 0),
        analyticsOnly: Number(summary?.analyticsOnly ?? 0),
        marketingOnly: Number(summary?.marketingOnly ?? 0),
        rejectedAll: Number(summary?.rejectedAll ?? 0),
      },
    }
  }

  if (q.action === 'policy-status') {
    const pageType = await db.query.contentTypes.findFirst({
      where: and(eq(contentTypes.siteId, siteId), eq(contentTypes.slug, 'page')),
      columns: { id: true },
    })
    const existing = pageType
      ? await db.query.contentItems.findFirst({
          where: and(eq(contentItems.siteId, siteId), eq(contentItems.slug, 'privacy')),
          columns: { id: true, title: true, status: true, updatedAt: true },
        })
      : null
    return { exists: Boolean(existing), page: existing ?? null }
  }

  if (!q.email) throw badRequest('Provide an email address.')
  const result = await lookupSubjectByEmail(db, siteId, q.email)

  if (q.action === 'dsar-export') {
    setResponseHeader(event, 'Content-Disposition', `attachment; filename="gdpr-export-${new Date().toISOString().slice(0, 10)}.json"`)
    return result
  }

  return {
    email: result.email,
    exportedAt: result.exportedAt,
    counts: result.counts,
    warnings: result.warnings,
  }
})

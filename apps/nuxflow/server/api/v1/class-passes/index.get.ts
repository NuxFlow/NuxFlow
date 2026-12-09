import { defineEventHandler, setHeader } from 'h3'
import { z } from 'zod'
import { and, desc, eq } from 'drizzle-orm'
import { classPasses, classPassHoldings, contentItems, eventRsvps } from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'
import { writeAuditLog } from '../../../utils/audit'
import type { AdminClassPass } from '../../../../shared/lib/membership-types'
import { csvCell } from '../../../../shared/lib/csv'
import type { ClassPassHolding } from '../../../../shared/lib/booking-types'
import { containsText } from '../../../utils/db-helpers'
import { passOnlyFor, termNamesById } from '../../../utils/class-passes'

const querySchema = z.object({
  // Part of a holder's name or address.
  search: z.string().trim().max(200).optional(),
  format: z.enum(['json', 'csv']).default('json'),
  /** When set, returns the booking usage history for one pass holding. */
  holdingId: z.string().trim().min(1).max(64).optional(),
})

// Admin → Class passes: what's on sale, and who holds what. The holders are personal data.
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const { search, format, holdingId } = parseQuery(event, querySchema)

  if (holdingId) {
    const usage = await db.select({
      rsvpId: eventRsvps.id,
      eventId: eventRsvps.contentItemId,
      eventTitle: contentItems.title,
      occurrenceDate: eventRsvps.occurrenceDate,
      seats: eventRsvps.seats,
      creditsSpent: eventRsvps.creditsSpent,
      status: eventRsvps.status,
      createdAt: eventRsvps.createdAt,
    })
      .from(eventRsvps)
      .leftJoin(contentItems, and(eq(contentItems.id, eventRsvps.contentItemId), eq(contentItems.siteId, siteId)))
      .where(and(eq(eventRsvps.siteId, siteId), eq(eventRsvps.passHoldingId, holdingId)))
      .orderBy(desc(eventRsvps.createdAt))
      .limit(200)
    return { usage }
  }

  const [passes, holdings] = await Promise.all([
    db.query.classPasses.findMany({ where: eq(classPasses.siteId, siteId), orderBy: [desc(classPasses.createdAt)] }),
    db.query.classPassHoldings.findMany({
      where: and(
        eq(classPassHoldings.siteId, siteId),
        containsText([classPassHoldings.email, classPassHoldings.name], search),
      ),
      orderBy: [desc(classPassHoldings.createdAt)],
      limit: format === 'csv' ? 5_000 : 500,
    }),
  ])

  if (format === 'csv') {
    await writeAuditLog(event, userId, {
      action: 'export',
      resource: 'class_pass_holding',
      after: { format: 'csv', count: holdings.length, search: search ?? null },
    })
    const header = 'id,name,email,pass,status,creditsRemaining,creditsUsed,creditsTotal,expiresAt,amountPaid,currency,discountCode,discount,tax,createdAt'
    const rows = holdings.map(h => [
      h.id,
      h.name,
      h.email,
      h.passName,
      h.status,
      Math.max(0, h.creditsTotal - h.creditsUsed),
      h.creditsUsed,
      h.creditsTotal,
      h.expiresAt,
      h.amountPaid,
      h.currency,
      h.discountCode,
      h.amountDiscount,
      h.amountTax,
      h.createdAt,
    ].map(csvCell).join(','))
    setHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
    setHeader(event, 'Content-Disposition', 'attachment; filename="class-pass-holders.csv"')
    return [header, ...rows].join('\n')
  }

  const names = await termNamesById(db, siteId, passes.flatMap(p => p.allowedTermIds ?? []))
  const withRules: AdminClassPass[] = passes.map(p => ({ ...p, onlyFor: passOnlyFor(p.allowedTermIds, names) }))
  return { passes: withRules, holdings: holdings satisfies ClassPassHolding[] }
})

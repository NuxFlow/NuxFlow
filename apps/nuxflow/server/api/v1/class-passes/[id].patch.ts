import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { and, eq } from 'drizzle-orm'
import { classPasses, classPassHoldings } from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'
import { writeAuditLog } from '../../../utils/audit'
import { refundUnusedCredits } from '../../../utils/class-passes'
import { validateSiteTermIds } from '../../../utils/taxonomy'

const bodySchema = z.discriminatedUnion('action', [
  // Changes to what's on sale. People who already bought keep what they bought.
  z.object({
    action: z.literal('update'),
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().max(500).nullish(),
    credits: z.number().int().min(1).max(1000).optional(),
    price: z.number().min(0.5).max(999_999).optional(),
    currency: z.string().regex(/^[a-z]{3}$/i, 'Use a three-letter currency code, such as GBP').transform(c => c.toUpperCase()).optional(),
    validDays: z.number().int().min(1).max(3650).nullish(),
    isActive: z.boolean().optional(),
    introOnly: z.boolean().optional(),
    // Changing these doesn't change passes already bought, which keep the terms they came with.
    allowedTermIds: z.array(z.string().min(1).max(64)).max(50).nullish(),
  }),
  // On someone's pass (`id` is the holding's): money back for the credits they haven't used.
  z.object({ action: z.literal('refund-holding') }),
  // Adjust a holder's session allowance or expiry date (e.g. extending a pass after illness).
  z.object({
    action: z.literal('update-holding'),
    creditsTotal: z.number().int().min(1).max(10_000).optional(),
    creditsUsed: z.number().int().min(0).max(10_000).optional(),
    expiresAt: z.string().datetime({ offset: true }).nullable().optional(),
  }),
])

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const body = await parseBody(event, bodySchema)

  if (body.action === 'refund-holding') {
    const holding = await db.query.classPassHoldings.findFirst({ where: and(eq(classPassHoldings.id, id), eq(classPassHoldings.siteId, siteId)) })
    if (!holding) notFound('That pass was not found.')
    const result = await refundUnusedCredits(event, holding)
    await writeAuditLog(event, userId, { action: 'update', resource: 'class_pass_holding', resourceId: id, after: { status: 'refunded', ...result } })
    return result
  }

  if (body.action === 'update-holding') {
    const holding = await db.query.classPassHoldings.findFirst({ where: and(eq(classPassHoldings.id, id), eq(classPassHoldings.siteId, siteId)) })
    if (!holding) notFound('That pass was not found.')
    const nextTotal = body.creditsTotal ?? holding.creditsTotal
    const nextUsed = body.creditsUsed ?? holding.creditsUsed
    if (nextUsed > nextTotal) validationError('Used sessions cannot exceed total sessions.')
    const nextExpiresAt = body.expiresAt === undefined ? holding.expiresAt : body.expiresAt
    await db.update(classPassHoldings)
      .set({
        creditsTotal: nextTotal,
        creditsUsed: nextUsed,
        expiresAt: nextExpiresAt,
        updatedAt: new Date().toISOString(),
      })
      .where(and(eq(classPassHoldings.id, id), eq(classPassHoldings.siteId, siteId)))
    await writeAuditLog(event, userId, {
      action: 'update',
      resource: 'class_pass_holding',
      resourceId: id,
      before: { creditsTotal: holding.creditsTotal, creditsUsed: holding.creditsUsed, expiresAt: holding.expiresAt },
      after: { creditsTotal: nextTotal, creditsUsed: nextUsed, expiresAt: nextExpiresAt },
    })
    return { id, creditsTotal: nextTotal, creditsUsed: nextUsed, expiresAt: nextExpiresAt }
  }

  const { action: _action, allowedTermIds: terms, ...rest } = body
  const fields = {
    ...rest,
    ...(terms !== undefined ? { allowedTermIds: terms?.length ? await validateSiteTermIds(db, siteId, terms) : null } : {}),
  }
  const [row] = await db.update(classPasses)
    .set({ ...fields, updatedAt: new Date().toISOString() })
    .where(and(eq(classPasses.id, id), eq(classPasses.siteId, siteId)))
    .returning({ id: classPasses.id })
  if (!row) notFound('That pass was not found.')
  await writeAuditLog(event, userId, { action: 'update', resource: 'class_pass', resourceId: id, after: fields })
  return { id }
})

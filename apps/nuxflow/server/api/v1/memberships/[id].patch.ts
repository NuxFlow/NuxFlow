import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { membershipTiers } from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'
import { scopedById } from '../../../utils/db-helpers'
import { requireRole } from '../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../utils/audit'
import { getMembershipTierByIdOrThrow } from '../../../utils/resource-queries'
import { resolveStringSetting } from '../../../utils/settings'
import { StripeProvider } from '../../../utils/payments/stripe'
import { syncPaymentProvider } from '../../../utils/payments/sync'
import { requireSiteId } from '../../../utils/site-context'
import { requirePlanFeature } from '../../../utils/hosting-plans'

const bodySchema = z.object({
  name: z.string().min(1).max(100).optional(),
  description: z.string().optional(),
  price: z.number().min(0).optional(),
  currency: z.string().length(3).optional(),
  interval: z.enum(['month', 'year', 'one_time']).optional(),
  features: z.array(z.string()).optional(),
  allowPromotionCodes: z.boolean().optional(),
  trialPeriodDays: z.number().int().min(0).max(365).nullable().optional(),
  isActive: z.boolean().optional(),
  stripeProductId: z.string().optional(),
  stripePriceId: z.string().optional(),
  lsProductId: z.string().optional(),
  lsVariantId: z.string().optional(),
  paddleProductId: z.string().optional(),
})

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  await requirePlanFeature(event, 'memberships')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const body = await parseBody(event, bodySchema)

  const tier = await getMembershipTierByIdOrThrow(db, siteId, id)

  let stripeProductId = body.stripeProductId !== undefined ? body.stripeProductId : tier.stripeProductId
  let stripePriceId = body.stripePriceId !== undefined ? body.stripePriceId : tier.stripePriceId
  const lsProductId = body.lsProductId !== undefined ? body.lsProductId : tier.lsProductId
  const lsVariantId = body.lsVariantId !== undefined ? body.lsVariantId : tier.lsVariantId

  const targetPrice = body.price !== undefined ? body.price : tier.price
  const targetCurrency = body.currency !== undefined ? body.currency : tier.currency
  const targetInterval = body.interval !== undefined ? body.interval : tier.interval
  const targetName = body.name !== undefined ? body.name : tier.name
  const targetDescription = body.description !== undefined ? body.description : (tier.description ?? undefined)

  if (targetPrice > 0) {
    // ── Stripe sync ────────────────────────────────────────────────────────
    const stripeSecretKey = await resolveStringSetting(event, 'payments.stripe_secret_key', 'stripeSecretKey')
    if (stripeSecretKey) {
      await syncPaymentProvider('Stripe', 'tier update', async () => {
        const stripe = new StripeProvider(stripeSecretKey)
        if (!stripeProductId) {
          const product = await stripe.createProduct(targetName, targetDescription)
          const price = await stripe.createPrice(product.id, targetPrice, targetCurrency, targetInterval)
          stripeProductId = product.id
          stripePriceId = price.id
        } else {
          if (body.name !== undefined || body.description !== undefined) {
            await stripe.updateProduct(stripeProductId, targetName, targetDescription)
          }
          const priceChanged = body.price !== undefined && body.price !== tier.price
          const currencyChanged = body.currency !== undefined && body.currency !== tier.currency
          const intervalChanged = body.interval !== undefined && body.interval !== tier.interval
          if (priceChanged || currencyChanged || intervalChanged || !stripePriceId) {
            const oldPriceId = stripePriceId
            const price = await stripe.createPrice(stripeProductId, targetPrice, targetCurrency, targetInterval)
            stripePriceId = price.id
            // Existing subscribers stay on the old price (and keep their tier, see
            // webhook-sync.ts); archiving only stops new checkouts using it.
            if (oldPriceId) await stripe.archivePrice(oldPriceId).catch(err => console.warn('[memberships] Archiving the old Stripe price failed:', err))
          }
        }
      })
    }

    // Lemon Squeezy has no API for creating products or variants: its variant id is
    // copied in by hand (Admin → Memberships), and never changed here.
  }

  const update = db.update(membershipTiers)
    .set({
      ...body,
      ...(body.trialPeriodDays !== undefined || body.interval === 'one_time'
        ? {
            trialPeriodDays: targetInterval === 'one_time'
              ? null
              : (body.trialPeriodDays && body.trialPeriodDays > 0 ? body.trialPeriodDays : null),
          }
        : {}),
      stripeProductId: stripeProductId || null,
      stripePriceId: stripePriceId || null,
      lsProductId: lsProductId || null,
      lsVariantId: lsVariantId || null,
      // An emptied box clears it, like the others (not stored as an empty string).
      ...(body.paddleProductId !== undefined ? { paddleProductId: body.paddleProductId || null } : {}),
      updatedAt: new Date().toISOString(),
    })
    .where(scopedById(membershipTiers.id, id, membershipTiers.siteId, siteId))

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'update', resource: 'membership_tier', resourceId: id, before: tier, after: body,
  })
  await batchWithAudit(db, [update], auditInsert)

  const updated = await db.query.membershipTiers.findFirst({
    where: (t, { and: and_, eq: eq_ }) => and_(eq_(t.id, id), eq_(t.siteId, siteId)),
  })
  return updated
})

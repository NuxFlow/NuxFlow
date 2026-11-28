import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { membershipTiers } from '@nuxflow/db/schema'
import { ulid } from 'ulid'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../utils/audit'
import { created } from '../../../utils/response'
import { resolveStringSetting } from '../../../utils/settings'
import { StripeProvider } from '../../../utils/payments/stripe'
import { syncPaymentProvider } from '../../../utils/payments/sync'
import { requireSiteId } from '../../../utils/site-context'
import { requirePlanFeature } from '../../../utils/hosting-plans'

const bodySchema = z.object({
  name: z.string().min(1).max(100),
  description: z.string().optional(),
  price: z.number().min(0),
  currency: z.string().length(3).default('USD'),
  interval: z.enum(['month', 'year', 'one_time']).default('month'),
  features: z.array(z.string()).default([]),
  allowPromotionCodes: z.boolean().default(false),
  trialPeriodDays: z.number().int().min(0).max(365).nullable().optional(),
  isActive: z.boolean().default(true),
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
  const body = await parseBody(event, bodySchema)

  let stripeProductId = body.stripeProductId
  let stripePriceId = body.stripePriceId
  const lsProductId = body.lsProductId
  const lsVariantId = body.lsVariantId

  if (body.price > 0) {
    // Auto-sync to Stripe if configured and not manually provided
    if (!stripePriceId) {
      const stripeSecretKey = await resolveStringSetting(event, 'payments.stripe_secret_key', 'stripeSecretKey')
      if (stripeSecretKey) {
        await syncPaymentProvider('Stripe', 'tier creation', async () => {
          const stripe = new StripeProvider(stripeSecretKey)
          const product = await stripe.createProduct(body.name, body.description || undefined)
          const price = await stripe.createPrice(product.id, body.price, body.currency, body.interval)
          stripeProductId = product.id
          stripePriceId = price.id
        })
      }
    }

    // Lemon Squeezy has no API for creating products or variants: its variant id is
    // copied in by hand (docs/payments-setup.md).
  }

  const id = ulid()
  const tierInsert = db.insert(membershipTiers).values({
    id,
    siteId,
    name: body.name,
    description: body.description ?? null,
    price: body.price,
    currency: body.currency,
    interval: body.interval,
    features: body.features,
    allowPromotionCodes: body.allowPromotionCodes,
    trialPeriodDays: body.interval === 'one_time' ? null : (body.trialPeriodDays && body.trialPeriodDays > 0 ? body.trialPeriodDays : null),
    isActive: body.isActive,
    stripeProductId: stripeProductId || null,
    stripePriceId: stripePriceId || null,
    lsProductId: lsProductId || null,
    lsVariantId: lsVariantId || null,
    paddleProductId: body.paddleProductId || null,
  })

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'create',
    resource: 'membership_tier',
    resourceId: id,
    after: { name: body.name, price: body.price, currency: body.currency, interval: body.interval },
  })

  // The response needs the full row back (server-generated defaults like
  // createdAt), so the SELECT stays a separate round trip — but the insert
  // and audit log no longer need one each.
  await batchWithAudit(db, [tierInsert], auditInsert)

  const tier = await db.query.membershipTiers.findFirst({
    where: (t, { and: and_, eq: eq_ }) => and_(eq_(t.id, id), eq_(t.siteId, siteId)),
  })

  return created(event, tier)
})

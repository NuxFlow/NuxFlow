import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { eq, inArray } from 'drizzle-orm'
import { hostingPlans, hostingSubscriptions, users } from '@nuxflow/db/schema'
import { useDb } from '../../../../utils/db'
import { requireSuperAdmin } from '../../../../utils/permissions'
import { requireControlPlane } from '../../../../utils/control-plane'
import { requireHostingPlatform } from '../../../../utils/hosting-platform'
import { eventForSite, getPrimarySite } from '../../../../utils/site-info'
import { getStripeProvider } from '../../../../utils/payments/resolve'
import { sendTemplatedEmail } from '../../../../utils/email-template'
import { accountsUrl, isCentralAuth } from '../../../../utils/accounts-origin'
import { writeAuditLog } from '../../../../utils/audit'
import { formatMoney, toMinorUnits } from '../../../../../shared/lib/money'

const bodySchema = z.object({
  subscriptionIds: z.array(z.string().min(1)).min(1).max(100),
  targetPlanId: z.string().min(1).optional(),
  sendNoticeEmail: z.boolean().default(true),
  preserveDiscount: z.boolean().default(true),
})

/**
 * Schedules renewal-time Stripe Subscription price changes for a cohort of hosting
 * subscribers (e.g. moving grandfathered subscribers onto a new plan price at their next
 * renewal date without mid-cycle proration).
 */
export default defineEventHandler(async (event) => {
  requireControlPlane(event)
  const { userId } = await requireSuperAdmin(event)
  await requireHostingPlatform(event)
  const body = await parseBody(event, bodySchema)
  const db = useDb(event)

  const primary = await getPrimarySite(event)
  if (!primary) throw conflict('No primary site configured.')
  const primaryEvent = eventForSite(event, primary.id)
  const stripe = await getStripeProvider(primaryEvent)

  const targetPlan = body.targetPlanId
    ? await db.query.hostingPlans.findFirst({ where: eq(hostingPlans.id, body.targetPlanId) })
    : null
  if (body.targetPlanId && !targetPlan) throw notFound('Target plan not found.')

  const rows = await db.select().from(hostingSubscriptions)
    .where(inArray(hostingSubscriptions.id, body.subscriptionIds))

  const migrated: string[] = []
  const skipped: Array<{ id: string; reason: string }> = []
  const failed: Array<{ id: string; error: string }> = []

  for (const sub of rows) {
    if (!sub.stripeSubscriptionId || (sub.status !== 'active' && sub.status !== 'trialing')) {
      skipped.push({ id: sub.id, reason: `Subscription is ${sub.status}` })
      continue
    }
    const plan = targetPlan ?? await db.query.hostingPlans.findFirst({ where: eq(hostingPlans.id, sub.planId) })
    if (!plan) {
      skipped.push({ id: sub.id, reason: 'Plan not found' })
      continue
    }
    const newPriceId = sub.interval === 'year' ? plan.stripePriceYearlyId : plan.stripePriceMonthlyId
    const newMajor = sub.interval === 'year' ? plan.priceYearly : plan.priceMonthly
    if (!newPriceId || newMajor == null) {
      skipped.push({ id: sub.id, reason: `Plan "${plan.name}" has no ${sub.interval}ly Stripe price` })
      continue
    }
    if (sub.stripePriceId === newPriceId) {
      skipped.push({ id: sub.id, reason: 'Already on this price' })
      continue
    }

    try {
      await stripe.scheduleSubscriptionPriceChange({
        subscriptionId: sub.stripeSubscriptionId,
        newPriceId,
        preserveDiscount: body.preserveDiscount,
      })
      migrated.push(sub.id)

      if (body.sendNoticeEmail) {
        const owner = await db.query.users.findFirst({ where: eq(users.id, sub.ownerUserId), columns: { email: true } })
        if (owner) {
          const oldLabel = sub.unitAmountMinor != null
            ? formatMoney(sub.unitAmountMinor, sub.currency || plan.currency)
            : 'your current rate'
          const newLabel = formatMoney(toMinorUnits(newMajor, plan.currency), plan.currency)
          const effective = sub.currentPeriodEnd
            ? new Date(sub.currentPeriodEnd).toLocaleDateString('en-GB', { dateStyle: 'medium' })
            : 'your next renewal date'
          await sendTemplatedEmail(primaryEvent, {
            to: owner.email,
            subject: `Upcoming price update for ${sub.requestedSiteName}`,
            category: 'billing',
            template: {
              heading: 'Upcoming update to your hosting plan price',
              paragraphs: [
                `Starting on ${effective}, your ${plan.name} (${sub.interval}ly) subscription for ${sub.requestedSiteName} will update from ${oldLabel} to ${newLabel}.`,
                'No action is needed if you wish to continue. You can manage your plan or cancel anytime under Billing in My hosting.',
              ],
              action: { label: 'Manage billing', url: isCentralAuth() ? accountsUrl('/account/hosting') : '/account/hosting' },
            },
          }).catch(() => {})
        }
      }
    }
    catch (err) {
      failed.push({ id: sub.id, error: err instanceof Error ? err.message : String(err) })
    }
  }

  await writeAuditLog(event, userId, {
    action: 'update',
    resource: 'hosting_subscription_cohort',
    resourceId: body.targetPlanId ?? 'plan_current',
    after: { migrated: migrated.length, skipped: skipped.length, failed: failed.length, targetPlanId: body.targetPlanId ?? null },
  })

  return { migrated, skipped, failed }
})

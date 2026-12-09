import Stripe from 'stripe'
import type { PaymentProvider } from './types'
import { toMinorUnits } from '../../../shared/lib/money'

/**
 * Tier prices are stored in major units (e.g. 9.99). Stripe wants the smallest currency
 * unit, which is not always cents: ¥1000 is unit_amount 1000, not 100000, and three-decimal
 * currencies use thousandths with the last digit 0. The rules live in shared/lib/money.ts.
 */
export const toStripeUnitAmount = toMinorUnits

export class StripeProvider implements PaymentProvider {
  private client: Stripe

  constructor(secretKey: string) {
    this.client = new Stripe(secretKey)
  }

  // Customers are per (email, site), tagged via metadata. One Stripe account can back
  // several NuxFlow sites (the operator's own sites share the deployment's key), and a
  // billing-portal session shows *every* subscription on its customer — a customer shared
  // across sites let a member of one site see and cancel their subscriptions on another.
  async createCustomer(email: string, name: string, siteId: string) {
    return this.client.customers.create({ email, name, metadata: { nuxflowSiteId: siteId } })
  }

  async findCustomerForSite(email: string, siteId: string) {
    const result = await this.client.customers.list({ email, limit: 100 })
    return result.data.find(c => c.metadata?.nuxflowSiteId === siteId && c.metadata?.nuxflowHosting !== '1') ?? null
  }

  /** Isolated Stripe Customer for hosting platform subscriptions so Billing Portal never mixes CMS memberships. */
  async createHostingCustomer(email: string, name: string, siteId: string) {
    return this.client.customers.create({ email, name, metadata: { nuxflowSiteId: siteId, nuxflowHosting: '1' } })
  }

  async findHostingCustomer(email: string, siteId: string) {
    const result = await this.client.customers.list({ email, limit: 100 })
    return result.data.find(c => c.metadata?.nuxflowSiteId === siteId && c.metadata?.nuxflowHosting === '1') ?? null
  }

  async resolvePromotionCode(code: string): Promise<{
    id: string
    code: string
    percentOff: number | null
    amountOff: number | null
    currency: string | null
    duration: string
    durationInMonths: number | null
  } | null> {
    const res = await this.client.promotionCodes.list({
      code: code.trim(),
      active: true,
      limit: 1,
      expand: ['data.coupon'],
    })
    const pc = res.data[0]
    if (!pc) return null
    const raw = pc as unknown as {
      coupon?: Stripe.Coupon
      promotion?: { coupon?: Stripe.Coupon | string }
    }
    const coupon = raw.coupon ?? (typeof raw.promotion?.coupon === 'object' ? raw.promotion.coupon : undefined)
    if (!coupon || !coupon.valid) return null
    return {
      id: pc.id,
      code: pc.code,
      percentOff: coupon.percent_off ?? null,
      amountOff: coupon.amount_off ?? null,
      currency: coupon.currency ?? null,
      duration: coupon.duration,
      durationInMonths: coupon.duration_in_months ?? null,
    }
  }

  async createProduct(name: string, description?: string) {
    return this.client.products.create({
      name,
      description: description || undefined,
    })
  }

  async updateProduct(productId: string, name: string, description?: string) {
    return this.client.products.update(productId, {
      name,
      description: description || undefined,
    })
  }

  async createPrice(productId: string, unitAmount: number, currency: string, interval: 'month' | 'year' | 'one_time') {
    const isRecurring = interval !== 'one_time'
    return this.client.prices.create({
      product: productId,
      unit_amount: toStripeUnitAmount(unitAmount, currency),
      currency: currency.toLowerCase(),
      ...(isRecurring ? {
        recurring: {
          interval: interval as 'month' | 'year',
        },
      } : {}),
    })
  }

  async createCheckoutSession(opts: {
    customerId: string
    priceId: string
    successUrl: string
    cancelUrl: string
    metadata?: Record<string, string>
    /** Free days before the first charge; the card is still taken at checkout. */
    trialDays?: number
    /** Allow customers to enter Stripe Promotion Codes at checkout. */
    allowPromotionCodes?: boolean
    /** Pre-applied Stripe Promotion Code ID (mutually exclusive with allowPromotionCodes). */
    promotionCodeId?: string
    /** Enable Stripe Tax & billing address collection. */
    automaticTax?: boolean
    /** Collect B2B VAT / Tax IDs at checkout. */
    taxIdCollection?: boolean
    /** Human-readable site label shown on the Stripe subscription & portal. */
    subscriptionDescription?: string
    /** Flexible billing mode, which Stripe needs to pause a subscription after failed payments. */
    flexibleBilling?: boolean
    paymentMethodCollection?: 'always' | 'if_required'
  }) {
    const params: Stripe.Checkout.SessionCreateParams = {
      customer: opts.customerId,
      mode: 'subscription',
      line_items: [{ price: opts.priceId, quantity: 1 }],
      success_url: opts.successUrl,
      cancel_url: opts.cancelUrl,
      metadata: opts.metadata,
      subscription_data: {
        metadata: opts.metadata,
        ...(opts.subscriptionDescription ? { description: opts.subscriptionDescription } : {}),
        ...(opts.trialDays ? { trial_period_days: opts.trialDays } : {}),
        ...(opts.flexibleBilling ? { billing_mode: { type: 'flexible' as const } } : {}),
      },
    }
    if (opts.promotionCodeId) {
      params.discounts = [{ promotion_code: opts.promotionCodeId }]
    }
    else if (opts.allowPromotionCodes) {
      params.allow_promotion_codes = true
    }
    if (opts.automaticTax) {
      params.automatic_tax = { enabled: true }
      params.billing_address_collection = 'required'
      params.customer_update = { address: 'auto', name: 'auto' }
    }
    if (opts.taxIdCollection) {
      params.tax_id_collection = { enabled: true }
    }
    if (opts.paymentMethodCollection) {
      params.payment_method_collection = opts.paymentMethodCollection
    }
    return this.client.checkout.sessions.create(params)
  }

  /**
   * A one-off payment rather than a subscription: a one-time membership tier (`priceId`), or
   * a booking or class pass (`item`, priced at the moment of checkout so nothing has to be
   * synced to Stripe first). A guest gets `customerEmail`, with no Stripe customer made.
   * `expiresInMinutes` can't be under Stripe's minimum of 30.
   *
   * Card only: a booking takes a place straight away, and slower methods such as bank debits
   * would hold that place for days and could still fail after the class has happened.
   */
  async createPaymentCheckout(opts: {
    customerId?: string
    customerEmail?: string
    priceId?: string
    item?: { name: string; description?: string; amount: number; currency: string; quantity: number }
    successUrl: string
    cancelUrl: string
    metadata: Record<string, string>
    expiresInMinutes?: number
    allowPromotionCodes?: boolean
    /** Stripe Tax on an inline-priced item; asks for a billing address so Stripe knows where they are. */
    automaticTax?: boolean
    /** With `automaticTax`: the price already includes tax (Stripe takes it out of it). */
    pricesIncludeTax?: boolean
  }) {
    const params: Stripe.Checkout.SessionCreateParams = {
      mode: 'payment',
      allowed_payment_method_types: ['card'],
      line_items: [opts.item
        ? {
            quantity: opts.item.quantity,
            price_data: {
              currency: opts.item.currency.toLowerCase(),
              unit_amount: toStripeUnitAmount(opts.item.amount, opts.item.currency),
              ...(opts.automaticTax ? { tax_behavior: opts.pricesIncludeTax ? 'inclusive' as const : 'exclusive' as const } : {}),
              product_data: { name: opts.item.name, ...(opts.item.description ? { description: opts.item.description } : {}) },
            },
          }
        : { price: opts.priceId, quantity: 1 }],
      success_url: opts.successUrl,
      cancel_url: opts.cancelUrl,
      metadata: opts.metadata,
      payment_intent_data: { metadata: opts.metadata },
      ...(opts.allowPromotionCodes ? { allow_promotion_codes: true } : {}),
    }
    if (opts.customerId) params.customer = opts.customerId
    else params.customer_email = opts.customerEmail
    if (opts.expiresInMinutes) params.expires_at = Math.floor(Date.now() / 1000) + opts.expiresInMinutes * 60
    if (opts.automaticTax && opts.item) {
      params.automatic_tax = { enabled: true }
      params.billing_address_collection = 'required'
    }
    return this.client.checkout.sessions.create(params)
  }

  /**
   * A shop basket: several lines priced now (nothing is synced to Stripe first), one delivery
   * option when something has to be posted, and optionally Stripe Tax. Amounts are minor
   * units. Card only, like bookings: stock is kept while they pay, and a slow bank payment
   * would keep it for days and could still fail.
   */
  async createOrderCheckout(opts: {
    customerEmail?: string
    currency: string
    lines: { name: string; description?: string; image?: string; unitMinor: number; quantity: number }[]
    /** Null: nothing to post, so no address is asked for. */
    shipping: { countries: string[]; label: string; amountMinor: number } | null
    automaticTax: boolean
    pricesIncludeTax: boolean
    successUrl: string
    cancelUrl: string
    metadata: Record<string, string>
    expiresInMinutes: number
    /** Customers can type a promotion code made in Stripe's dashboard. */
    allowPromotionCodes?: boolean
    /** Ask for a phone number (Stripe then requires one). */
    collectPhone?: boolean
    /** An optional note box with this label (up to 50 characters), read back as custom field `note`. */
    noteLabel?: string
  }) {
    const currency = opts.currency.toLowerCase()
    const taxBehavior = opts.pricesIncludeTax ? 'inclusive' as const : 'exclusive' as const
    const params: Stripe.Checkout.SessionCreateParams = {
      mode: 'payment',
      allowed_payment_method_types: ['card'],
      line_items: opts.lines.map(line => ({
        quantity: line.quantity,
        price_data: {
          currency,
          unit_amount: line.unitMinor,
          tax_behavior: taxBehavior,
          product_data: {
            name: line.name,
            ...(line.description ? { description: line.description } : {}),
            ...(line.image ? { images: [line.image] } : {}),
          },
        },
      })),
      success_url: opts.successUrl,
      cancel_url: opts.cancelUrl,
      metadata: opts.metadata,
      payment_intent_data: { metadata: opts.metadata },
      expires_at: Math.floor(Date.now() / 1000) + opts.expiresInMinutes * 60,
      automatic_tax: { enabled: opts.automaticTax },
    }
    if (opts.allowPromotionCodes) params.allow_promotion_codes = true
    if (opts.collectPhone) params.phone_number_collection = { enabled: true }
    if (opts.noteLabel) {
      params.custom_fields = [{
        key: 'note',
        label: { type: 'custom', custom: opts.noteLabel.slice(0, 50) },
        type: 'text',
        optional: true,
        text: { maximum_length: 255 },
      }]
    }
    if (opts.customerEmail) params.customer_email = opts.customerEmail
    if (opts.shipping) {
      params.shipping_address_collection = { allowed_countries: opts.shipping.countries as Stripe.Checkout.SessionCreateParams.ShippingAddressCollection.AllowedCountry[] }
      params.shipping_options = [{
        shipping_rate_data: {
          type: 'fixed_amount',
          fixed_amount: { amount: opts.shipping.amountMinor, currency },
          display_name: opts.shipping.label,
          tax_behavior: taxBehavior,
        },
      }]
    }
    // Stripe Tax needs to know where the buyer is; with nothing posted, that's their billing address.
    else if (opts.automaticTax) params.billing_address_collection = 'required'
    return this.client.checkout.sessions.create(params)
  }

  async getCheckoutSession(sessionId: string) {
    return this.client.checkout.sessions.retrieve(sessionId)
  }

  /** The promotion codes a customer typed on a checkout, as they typed them (e.g. SUMMER10). */
  async getCheckoutPromotionCodes(sessionId: string): Promise<string[]> {
    const session = await this.client.checkout.sessions.retrieve(sessionId, { expand: ['discounts.promotion_code'] })
    return (session.discounts ?? [])
      .map(d => (d.promotion_code && typeof d.promotion_code === 'object' ? d.promotion_code.code : null))
      .filter((c): c is string => Boolean(c))
  }

  async expireCheckoutSession(sessionId: string) {
    return this.client.checkout.sessions.expire(sessionId)
  }

  /**
   * Gives money back; the whole payment unless `amount` (major units) says otherwise.
   * `idempotencyKey` makes a retry or a double click refund once, not twice.
   */
  async refundPayment(opts: { paymentIntentId: string; amount?: number; currency?: string; idempotencyKey: string }) {
    return this.client.refunds.create(
      {
        payment_intent: opts.paymentIntentId,
        ...(opts.amount !== undefined && opts.currency ? { amount: toStripeUnitAmount(opts.amount, opts.currency) } : {}),
      },
      { idempotencyKey: opts.idempotencyKey },
    )
  }

  async createBillingPortalSession(customerId: string, returnUrl: string) {
    return this.client.billingPortal.sessions.create({
      customer: customerId,
      return_url: returnUrl,
    })
  }

  // Deferred, not immediate — matches Paddle (`effective_from: 'next_billing_period'`) and
  // LemonSqueezy's own DELETE semantics, so a canceling customer keeps access through the
  // period they already paid for on every provider, not just those two. The real,
  // provider-side cancellation still happens automatically at period end; Stripe fires
  // `customer.subscription.deleted` at that point, which cancelSubscriptionFromWebhook
  // handles the same way as it always has.
  async cancelSubscription(subscriptionId: string) {
    return this.client.subscriptions.update(subscriptionId, { cancel_at_period_end: true })
  }

  /** Ends a subscription now, with no further charges — for when what it paid for is gone. */
  async cancelSubscriptionNow(subscriptionId: string) {
    return this.client.subscriptions.cancel(subscriptionId)
  }

  async archivePrice(priceId: string) {
    return this.client.prices.update(priceId, { active: false })
  }

  async getSubscription(subscriptionId: string) {
    return this.client.subscriptions.retrieve(subscriptionId, {
      expand: ['discounts.coupon', 'discounts.promotion_code'],
    })
  }

  /**
   * Schedules a subscription price change at the end of its current billing period using
   * Stripe Subscription Schedules (avoids mid-cycle proration surprises).
   */
  async scheduleSubscriptionPriceChange(opts: {
    subscriptionId: string
    newPriceId: string
    preserveDiscount?: boolean
  }) {
    const sub = await this.client.subscriptions.retrieve(opts.subscriptionId, { expand: ['discounts'] })
    const item = sub.items.data[0]
    if (!item) throw new Error('Subscription has no active items.')
    const scheduleId = typeof sub.schedule === 'string'
      ? sub.schedule
      : sub.schedule?.id ?? (await this.client.subscriptionSchedules.create({ from_subscription: sub.id })).id

    const existingDiscounts = (sub.discounts ?? [])
      .map(d => (typeof d === 'string' ? { discount: d } : { discount: d.id }))
      .filter(d => Boolean(d.discount))

    return this.client.subscriptionSchedules.update(scheduleId, {
      end_behavior: 'release',
      phases: [
        {
          start_date: item.current_period_start,
          end_date: item.current_period_end,
          items: [{ price: item.price.id, quantity: item.quantity ?? 1 }],
          ...(existingDiscounts.length ? { discounts: existingDiscounts } : {}),
        },
        {
          start_date: item.current_period_end,
          items: [{ price: opts.newPriceId, quantity: item.quantity ?? 1 }],
          ...(opts.preserveDiscount && existingDiscounts.length ? { discounts: existingDiscounts } : {}),
        },
      ],
    })
  }

  async constructWebhookEvent(payload: string, signature: string, secret: string) {
    return this.client.webhooks.constructEventAsync(payload, signature, secret)
  }
}

// What the shop's public API sends (server/utils/shop-checkout.ts): the basket's prices
// (POST /api/public/shop `quote`) and a customer's own order (GET /api/public/shop?order=,
// behind the order link's signature). Then what staff see: Admin → Orders
// (server/utils/order-admin.ts) and Admin → Shop. Import-free apart from other shared/lib types.
import type { orderLines, orders } from '@nuxflow/db/schema'
import type { CollectionDay } from './shop-collection'
import type { ShopSettings } from './shop'

/** One basket line, priced from the database (never from what the browser says). */
export interface PricedLine {
  variantId: string
  productId: string
  title: string
  label: string
  path: string
  image: string | null
  unitMinor: number
  quantity: number
  isDigital: boolean
  /** Null: not tracked. */
  stock: number | null
  /** Each one's weight, for delivery priced by weight. Null: not given (counts 0). */
  weightGrams: number | null
  /** Why it can't be bought as asked, in words fit to show; null when it can. */
  problem: string | null
}

export interface BasketQuote {
  lines: (Omit<PricedLine, 'stock' | 'weightGrams'> & { unit: string; total: string })[]
  subtotal: string
  shipping: string | null
  subtotalMinor: number
  shippingMinor: number
  currency: string
  pricesIncludeTax: boolean
  /** Tax is added at checkout (Stripe Tax on, prices without it). */
  taxAtCheckout: boolean
  /** Something has to be posted and the shop neither posts it nor offers collection. */
  cannotShip: boolean
  /** The shop posts somewhere (delivery can be chosen for posted goods). */
  canDeliver: boolean
  /**
   * Posting this basket: the countries to choose from, the one priced (the customer's choice,
   * else the shop's first), its options and the chosen one. Null when nothing is posted.
   */
  delivery: {
    countries: string[]
    country: string
    options: { id: string; label: string; price: string; priceMinor: number }[]
    optionId: string | null
  } | null
  /** Click and collect, when it's on and something in the basket isn't a download. */
  collection: { label: string; instructions: string; days: CollectionDay[] } | null
  /** The returns-policy page to agree to, when the shop has one. */
  returnsPath: string | null
  paymentsReady: boolean
  /** Customers can type a discount code on the payment page. */
  discountCodes: boolean
  /** The basket has a download and the shop asks for the buyer's consent (DOWNLOAD_CONSENT_TEXT). */
  downloadConsent: boolean
  /** Why this basket can't be paid for by card: it's free, or under the payment provider's smallest charge. Null when it can. */
  belowMinimum: string | null
  /** Only free downloads: no card payment, the downloads are emailed straight away. */
  free: boolean
}

/** The `orders.status` column's values. */
export type OrderStatus = typeof orders.$inferSelect['status']

export interface ShippingAddress {
  name?: string | null
  phone?: string | null
  line1?: string | null
  line2?: string | null
  city?: string | null
  state?: string | null
  postalCode?: string | null
  country?: string | null
}

/** A download's link on a paid order: how many goes are left, and until when. */
export interface DownloadState {
  left: number
  expiresAt: string
  available: boolean
}

/** The seller on a receipt: who they are, where, and how to reach them. Blank parts are null. */
export interface SellerDetails {
  name: string
  /** One line, e.g. "1 High Street, Leeds, LS1 1AA, GB". */
  address: string | null
  vatNumber: string | null
  companyNumber: string | null
  email: string | null
  phone: string | null
  /** The returns policy page, absolute. */
  returnsUrl: string | null
}

/** A customer's own order, as /checkout/order and /checkout/thanks show it. Amounts are formatted. */
export interface CustomerOrder {
  number: number
  status: OrderStatus
  email: string
  paidAt: string | null
  createdAt: string
  subtotal: string
  /** "Discount (SUMMER10)" and "−£5.00". */
  discount: { label: string; amount: string } | null
  shipping: string | null
  /** The delivery option chosen ("Express"), when the order is posted. */
  deliveryMethod: string | null
  tax: string | null
  total: string
  refunded: string | null
  shippingAddress: ShippingAddress | null
  /** Click and collect: when, what the shop calls it, and where/how. */
  collection: { when: string; label: string; instructions: string } | null
  /** Who sold it and how to reach them, as the receipt gives it. */
  seller: SellerDetails
  /** What they typed in the note box at checkout. */
  note: string | null
  /** The phone number Stripe's page asked for, when the shop asks for one. */
  phone?: string | null
  /** The download box they ticked at checkout (its wording), repeated as in the receipt. */
  downloadConsent?: string | null
  /** Once the team has posted it (or it's been collected): when, and the courier's tracking. */
  fulfilled: { kind: 'sent' | 'collected'; when: string; trackingNumber: string | null; trackingUrl: string | null } | null
  lines: {
    id: string
    name: string
    description: string | null
    quantity: number
    total: string
    download: (DownloadState & { url: string }) | null
  }[]
}

// ── Staff: Admin → Orders and Admin → Shop

/** What an order line is for. */
/** The `order_lines.kind` column's values. */
export type OrderLineKind = typeof orderLines.$inferSelect['kind']

/** An order as staff see it. Amounts are whole minor units. */
export interface AdminOrder {
  id: string
  number: number
  status: OrderStatus
  email: string
  name: string
  currency: string
  subtotalMinor: number
  discountMinor: number
  shippingMinor: number
  taxMinor: number
  totalMinor: number
  refundedMinor: number
  /** Click and collect: `collect`, with the chosen time (site time) in `collectAt`. */
  fulfilment: 'delivery' | 'collect'
  collectAt: string | null
  /** The delivery option chosen and paid for ("Express"). Null: collected, or ordered before options. */
  deliveryMethod?: string | null
  stripePaymentIntentId: string | null
  paidAt: string | null
  createdAt: string
  shippingAddress: ShippingAddress | null
  notes?: string | null
  /** From Stripe's page, when the shop asks for one. */
  phone?: string | null
  /** The customer's note from checkout (gift message, delivery instructions). */
  customerNote?: string | null
  /** The code(s) the customer typed, when the order had a discount. */
  discountCode?: string | null
  /** When a download buyer ticked the consent box. */
  downloadConsentAt?: string | null
  /** When the team marked it sent, or collected. */
  fulfilledAt?: string | null
  trackingNumber?: string | null
  trackingUrl?: string | null
}

/** One row of GET /api/v1/orders?view=customers. */
export interface AdminCustomerSummary {
  email: string
  name: string
  orderCount: number
  totalMinor: number
  currency: string
  lastOrderAt: string
}

export interface AdminCustomerList {
  customers: AdminCustomerSummary[]
  total: number
}

/** One row of the orders list, with a summary of what was bought. */
export interface AdminOrderSummary extends AdminOrder {
  lines: { kind: OrderLineKind; name: string; quantity: number; isDigital: boolean }[]
}

/** One currency's takings in Admin → Orders → Summary. Amounts are minor units. */
export interface AdminSalesTotals {
  currency: string
  orders: number
  grossMinor: number
  refundedMinor: number
  /** Gross less refunds. */
  netMinor: number
  averageMinor: number
  /** The same length of time just before, for comparison. */
  previousNetMinor: number
  previousOrders: number
}

/** GET /api/v1/orders?view=summary: takings and best sellers over the last `days` days. */
export interface AdminSalesSummary {
  days: number
  totals: AdminSalesTotals[]
  bestSellers: { name: string; kind: OrderLineKind; quantity: number; totalMinor: number; currency: string }[]
}

/** GET /api/v1/orders: one page of orders. */
export interface AdminOrderList {
  orders: AdminOrderSummary[]
  total: number
  page: number
  perPage: number
}

export interface AdminOrderLine {
  id: string
  kind: OrderLineKind
  name: string
  description: string | null
  quantity: number
  unitMinor: number
  totalMinor: number
  isDigital: boolean
  /** How many times its file has been downloaded. */
  downloads: number
  /** The variant's current SKU, for the packing slip (product lines only). */
  sku?: string | null
}

export interface AdminOrderRefund {
  id: string
  amountMinor: number
  reason: string | null
  createdBy: string | null
  createdAt: string
}

/** GET /api/v1/orders?id=: one order with its lines and refunds. */
export interface AdminOrderDetail {
  order: AdminOrder
  lines: AdminOrderLine[]
  refunds: AdminOrderRefund[]
  /** Refunded in Stripe's dashboard, so there's no refund row of ours for it. */
  refundedElsewhereMinor: number
  /** What a full refund would end (a booking, a pass…), for the warning beside the button. */
  refundNotes: string[]
}

/** GET /api/v1/shop: Admin → Shop (editors read it too, for the shop's currency). */
export interface ShopStatus {
  settings: ShopSettings
  /** The site's hosting plan includes the shop. */
  inPlan: boolean
  /** Stripe and its webhook are set up. */
  paymentsReady: boolean
  productCount: number
  hasProductType: boolean
}

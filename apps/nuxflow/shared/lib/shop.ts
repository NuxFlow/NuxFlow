/**
 * The shop's pure rules, shared by the server, the admin editor and the public pages:
 * variant names and combinations, prices shown, stock messages. Import-free (apart from the
 * equally pure money helpers) so it's easy to test.
 */
import { formatMoney } from './money'

export const MAX_OPTIONS = 3
export const MAX_OPTION_VALUES = 30
export const MAX_VARIANTS = 100
/** Stock at or below this says "only N left". */
export const LOW_STOCK = 5

export type ProductKind = 'physical' | 'digital'

export interface ProductVariantData {
  id: string
  sku: string | null
  /** One value per option name, in order. */
  options: string[]
  priceMinor: number
  compareAtMinor: number | null
  /** Null: not tracked. */
  stock: number | null
  weightGrams: number | null
  kind: ProductKind
  imageUrl: string | null
  isActive: boolean
}

/** One way of posting an order, with its own price and countries. */
export interface DeliveryOption {
  /** Made by Admin → Shop; kept so a basket's choice survives a settings change. */
  id: string
  /** "Standard delivery", "Express", "International". */
  label: string
  /** Where it's offered, from the shop's countries. Empty: all of them. */
  countries: string[]
  /** The price per order, minor units. */
  rateMinor: number
  /** Added for each started kilogram of the order's weight (variants' weights). 0: weight doesn't matter. */
  perKgMinor: number
  /** Free from this subtotal up. Null: never free. */
  freeOverMinor: number | null
}

export const MAX_DELIVERY_OPTIONS = 10

export interface ShopSettings {
  enabled: boolean
  /** ISO code, upper case: every price in the shop is in it. */
  currency: string
  /** UK/EU habit: prices include tax. US habit: tax is added at checkout. */
  pricesIncludeTax: boolean
  /** Stripe Tax works out and collects tax (an extra Stripe fee per sale). */
  stripeTax: boolean
  /** Two-letter country codes posted to. Empty: posted goods can't be bought. */
  shippingCountries: string[]
  /**
   * The ways an order can be posted, offered at checkout to the customer's country. Every
   * country in `shippingCountries` has at least one (deliveryOptionsProblem()).
   */
  deliveryOptions: DeliveryOption[]
  /** Click and collect: customers can collect posted goods instead (shop-collection.ts). */
  collectionEnabled: boolean
  /** What collecting is called at checkout. */
  collectionLabel: string
  /** Where and how to collect, shown at checkout and in the receipt. */
  collectionInstructions: string
  /** The soonest a customer can collect, in minutes after ordering. */
  collectionLeadMinutes: number
  /** How many days ahead (after today) collection times are offered. */
  collectionDays: number
  /** Customers can type a discount code on Stripe's payment page. The codes are made in Stripe's dashboard. */
  discountCodes: boolean
  /** Stripe's payment page asks for a phone number (it's then required), kept on the order. */
  askPhone: boolean
  /** Editors can open Admin → Orders: mark orders sent, print packing slips, resend receipts, export. Refunds and the sales summary stay with admins. */
  editorsHandleOrders: boolean
  /** Tell the team when a variant's tracked stock falls to this many or fewer. 0: never. */
  lowStockAt: number
  /** Stripe's payment page has an optional note box (a gift message, delivery instructions), kept on the order. */
  askNote: boolean
  /** The note box's label on Stripe's page (Stripe allows 50 characters). */
  noteLabel: string
  /** Who the seller is, on receipts. Blank: the name in Settings → Business, else the site's. */
  receiptName: string
  /** The seller's address on receipts, as lines. Blank: the address in Settings → Business. */
  receiptAddress: string
  /** Shown on receipts when the seller is VAT registered (and then they say prices include VAT). */
  vatNumber: string
  /** A limited company's registration number, shown on receipts. */
  companyNumber: string
  /** Slug of the page with the returns policy, linked from a box to tick before paying. */
  returnsPage: string
  /** Times each download link works, and for how many days after paying. */
  downloadLimit: number
  downloadDays: number
  /**
   * Download buyers tick a box: they want it now and lose their right to cancel once it starts.
   * UK/EU rules for digital content; without it they may cancel for 14 days even after downloading.
   */
  downloadConsent: boolean
}

export const DEFAULT_SHOP_SETTINGS: ShopSettings = {
  enabled: false,
  currency: 'GBP',
  pricesIncludeTax: true,
  stripeTax: false,
  shippingCountries: ['GB'],
  deliveryOptions: [{ id: 'standard', label: 'Standard delivery', countries: [], rateMinor: 0, perKgMinor: 0, freeOverMinor: null }],
  collectionEnabled: false,
  collectionLabel: 'Collect in person',
  collectionInstructions: '',
  collectionLeadMinutes: 60,
  collectionDays: 3,
  discountCodes: false,
  askPhone: false,
  askNote: false,
  lowStockAt: 3,
  editorsHandleOrders: false,
  noteLabel: 'Gift message or delivery note',
  receiptName: '',
  receiptAddress: '',
  vatNumber: '',
  companyNumber: '',
  returnsPage: '',
  downloadLimit: 5,
  downloadDays: 30,
  downloadConsent: true,
}

/** Most of one variant in a basket, and most lines in one. */
/** The box a download buyer ticks (also confirmed in their receipt). */
export const DOWNLOAD_CONSENT_TEXT = 'I want my download now. I understand that once the download starts, I lose my right to cancel.'

export const MAX_LINE_QUANTITY = 20
export const MAX_BASKET_LINES = 50

export interface BasketLine {
  quantity: number
  unitMinor: number
  isDigital: boolean
  /** Each one's weight, for delivery priced by weight. Null or missing: 0. */
  weightGrams?: number | null
}

export interface BasketTotals {
  subtotalMinor: number
  /** Something in it has to be posted. */
  needsShipping: boolean
  /** Delivery for the whole order; tax is added by Stripe where the shop collects it. */
  shippingMinor: number
  /** What's posted weighs this much (downloads and unweighed items count 0). */
  weightGrams: number
}

/**
 * A basket's money before tax: what Stripe is asked to charge for goods and delivery.
 * `delivery` is the option the customer chose (null: collected, or nowhere to post to).
 */
export function basketTotals(lines: readonly BasketLine[], delivery: Pick<DeliveryOption, 'rateMinor' | 'perKgMinor' | 'freeOverMinor'> | null): BasketTotals {
  const subtotalMinor = lines.reduce((sum, l) => sum + l.unitMinor * l.quantity, 0)
  const posted = lines.filter(l => !l.isDigital)
  const needsShipping = posted.length > 0
  const weightGrams = posted.reduce((sum, l) => sum + Math.max(0, l.weightGrams ?? 0) * l.quantity, 0)
  return { subtotalMinor, needsShipping, weightGrams, shippingMinor: needsShipping && delivery ? deliveryPrice(delivery, subtotalMinor, weightGrams) : 0 }
}

/** One option's price for an order: free over its threshold, else its rate plus each started kilogram. */
export function deliveryPrice(option: Pick<DeliveryOption, 'rateMinor' | 'perKgMinor' | 'freeOverMinor'>, subtotalMinor: number, weightGrams: number): number {
  if (option.freeOverMinor !== null && subtotalMinor >= option.freeOverMinor) return 0
  return option.rateMinor + option.perKgMinor * Math.ceil(Math.max(0, weightGrams) / 1000)
}

/**
 * The cheapest flat delivery rate to each posted-to country, grouped by price, for a
 * product's structured data (Google's merchant listings). An option charged by weight is
 * left out (the rate depends on the basket), and one free over a threshold the product's
 * lowest price already reaches counts as free. Countries with no flat option are left out.
 */
export function shippingRatesFor(
  shop: Pick<ShopSettings, 'shippingCountries' | 'deliveryOptions'>,
  lowestPriceMinor: number,
): { rateMinor: number; countries: string[] }[] {
  const byRate = new Map<number, string[]>()
  for (const country of shop.shippingCountries) {
    let best: number | null = null
    for (const o of deliveryOptionsFor(shop, country)) {
      if (o.perKgMinor > 0) continue
      const rate = o.freeOverMinor !== null && lowestPriceMinor >= o.freeOverMinor ? 0 : o.rateMinor
      if (best === null || rate < best) best = rate
    }
    if (best !== null) byRate.set(best, [...(byRate.get(best) ?? []), country])
  }
  return [...byRate].map(([rateMinor, countries]) => ({ rateMinor, countries })).sort((a, b) => a.rateMinor - b.rateMinor)
}

/** The options offered to a country the shop posts to (none for anywhere else). */
export function deliveryOptionsFor(shop: Pick<ShopSettings, 'shippingCountries' | 'deliveryOptions'>, country: string): DeliveryOption[] {
  if (!shop.shippingCountries.includes(country)) return []
  return shop.deliveryOptions.filter(o => o.countries.length === 0 || o.countries.includes(country))
}

/** Why these delivery settings can't be saved, in words for Admin → Shop; null when they can. */
export function deliveryOptionsProblem(shop: Pick<ShopSettings, 'shippingCountries' | 'deliveryOptions'>): string | null {
  const ids = new Set<string>()
  for (const option of shop.deliveryOptions) {
    if (ids.has(option.id)) return 'Two delivery options have the same id.'
    ids.add(option.id)
    const elsewhere = option.countries.find(c => !shop.shippingCountries.includes(c))
    if (elsewhere) return `"${option.label}" is for ${elsewhere}, which isn't one of the countries you post to.`
  }
  const uncovered = shop.shippingCountries.find(c => deliveryOptionsFor(shop, c).length === 0)
  if (uncovered) return `No delivery option covers ${uncovered}. Add one, or leave an option's countries empty to cover them all.`
  return null
}

/** Adds a variant to a stored basket, merging with a line already there, within the limits. */
export function addToBasket<T extends { variantId: string; quantity: number }>(lines: readonly T[], line: T): T[] {
  const existing = lines.find(l => l.variantId === line.variantId)
  if (existing) {
    return lines.map(l => (l === existing ? { ...l, quantity: Math.min(MAX_LINE_QUANTITY, l.quantity + line.quantity) } : l))
  }
  if (lines.length >= MAX_BASKET_LINES) return lines.slice()
  return [...lines, { ...line, quantity: Math.min(MAX_LINE_QUANTITY, Math.max(1, line.quantity)) }]
}

/** "M / Blue", or "" for a product with no options. */
export function variantLabel(options: readonly string[]): string {
  return options.filter(Boolean).join(' / ')
}

/**
 * Every combination of the options' values, in the order a shop owner reads them:
 * [["S","Red"], ["S","Blue"], ["M","Red"], …]. One empty combination when there are none.
 */
export function optionCombinations(values: readonly (readonly string[])[]): string[][] {
  return values.reduce<string[][]>(
    (combos, list) => combos.flatMap(combo => list.map(value => [...combo, value])),
    [[]],
  )
}

/** Same values in the same order: the same variant. Case and spacing don't count. */
export function sameOptions(a: readonly string[], b: readonly string[]): boolean {
  const norm = (v: string) => v.trim().toLowerCase()
  return a.length === b.length && a.every((v, i) => norm(v) === norm(b[i] ?? ''))
}

export type StockState = 'in_stock' | 'low' | 'out'

export function stockState(stock: number | null): StockState {
  if (stock === null) return 'in_stock'
  if (stock <= 0) return 'out'
  return stock <= LOW_STOCK ? 'low' : 'in_stock'
}

export function stockMessage(stock: number | null, kind: ProductKind = 'physical'): string {
  if (kind === 'digital' || stock === null) return 'In stock'
  if (stock <= 0) return 'Out of stock'
  return stock <= LOW_STOCK ? `Only ${stock} left` : 'In stock'
}

/** The variants a visitor can choose. */
export function sellableVariants<T extends Pick<ProductVariantData, 'isActive'>>(variants: readonly T[]): T[] {
  return variants.filter(v => v.isActive)
}

/** "£12.00", or "From £12.00" when the variants differ, or "" when nothing is on sale. */
export function priceLabel(variants: readonly Pick<ProductVariantData, 'priceMinor' | 'isActive'>[], currency: string, locale?: string): string {
  const prices = sellableVariants(variants).map(v => v.priceMinor)
  if (!prices.length) return ''
  const min = Math.min(...prices)
  const label = formatMoney(min, currency, locale)
  return prices.some(p => p !== min) ? `From ${label}` : label
}

/**
 * Checks a product's options and variants as the editor sends them. Returns the first problem
 * in words fit for the editor, or null.
 */
export function productProblem(optionNames: readonly string[], variants: readonly Pick<ProductVariantData, 'options' | 'sku' | 'priceMinor' | 'compareAtMinor'>[]): string | null {
  if (optionNames.length > MAX_OPTIONS) return `A product can have up to ${MAX_OPTIONS} options.`
  const names = optionNames.map(n => n.trim().toLowerCase())
  if (names.some(n => !n)) return 'Every option needs a name, such as Size.'
  if (new Set(names).size !== names.length) return 'Two options have the same name.'
  if (!variants.length) return 'A product needs at least one variant.'
  if (variants.length > MAX_VARIANTS) return `A product can have up to ${MAX_VARIANTS} variants.`
  for (const v of variants) {
    if (v.options.length !== optionNames.length || v.options.some(o => !o.trim())) return 'Every variant needs a value for each option.'
    if (v.priceMinor < 0) return 'A price can\'t be below zero.'
    if (v.compareAtMinor !== null && v.compareAtMinor <= v.priceMinor) return 'A "was" price has to be more than the price.'
  }
  for (let i = 0; i < variants.length; i++) {
    for (let j = i + 1; j < variants.length; j++) {
      if (sameOptions(variants[i]!.options, variants[j]!.options)) return `Two variants are both "${variantLabel(variants[i]!.options) || 'the default'}".`
    }
  }
  const skus = variants.map(v => v.sku?.trim().toLowerCase()).filter((s): s is string => Boolean(s))
  if (new Set(skus).size !== skus.length) return 'Two variants have the same SKU.'
  return null
}

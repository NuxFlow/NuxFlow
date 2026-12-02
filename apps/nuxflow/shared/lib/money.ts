/**
 * Money as whole minor units — pence, cents, or the whole unit for zero-decimal currencies
 * such as yen — exactly the numbers Stripe uses. Import-free, shared by the server and the
 * browser. Every new table stores these; the older booking and pass columns hold decimals and
 * are converted at the edges with `toMinorUnits()`/`fromMinorUnits()`.
 */

// https://docs.stripe.com/currencies#zero-decimal and #three-decimal
const ZERO_DECIMAL = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'])
const THREE_DECIMAL = new Set(['BHD', 'JOD', 'KWD', 'OMR', 'TND'])

/** Digits after the decimal point. */
export function currencyDecimals(currency: string): number {
  const code = currency.toUpperCase()
  if (ZERO_DECIMAL.has(code)) return 0
  if (THREE_DECIMAL.has(code)) return 3
  return 2
}

/**
 * A decimal amount (9.99) in minor units (999). Three-decimal currencies use thousandths with
 * the last digit 0, as Stripe requires.
 */
export function toMinorUnits(amount: number, currency: string): number {
  const decimals = currencyDecimals(currency)
  if (decimals === 0) return Math.round(amount)
  if (decimals === 3) return Math.round(amount * 100) * 10
  return Math.round(amount * 100)
}

/** Minor units back to a decimal amount, for the older decimal columns and for display. */
export function fromMinorUnits(minor: number, currency: string): number {
  const decimals = currencyDecimals(currency)
  return decimals === 0 ? minor : minor / 10 ** decimals
}

/** "£12.50", in the given locale (the site's, for anything rendered on the server). */
export function formatMoney(minor: number, currency: string, locale = 'en-GB'): string {
  const code = currency.toUpperCase()
  try {
    return new Intl.NumberFormat(locale, { style: 'currency', currency: code }).format(fromMinorUnits(minor, code))
  }
  catch {
    return `${fromMinorUnits(minor, code).toFixed(currencyDecimals(code))} ${code}`
  }
}

/** A three-letter ISO currency code, upper case. */
export const CURRENCY_RE = /^[A-Z]{3}$/

/**
 * The smallest charge Stripe takes in each currency, in minor units
 * (https://docs.stripe.com/currencies#minimum-and-maximum-charge-amounts). Strictly the rule
 * is about the account's settlement currency, so this is a guide that saves a visitor a
 * confusing failure; checkout also turns Stripe's own refusal into the same message.
 * Unlisted currencies: anything above zero.
 */
const STRIPE_MINIMUM_CHARGE: Record<string, number> = {
  USD: 50, AED: 200, AUD: 50, BGN: 100, BRL: 50, CAD: 50, CHF: 50, CZK: 1500, DKK: 250, EUR: 50,
  GBP: 30, HKD: 400, HUF: 17500, INR: 50, JPY: 50, MXN: 1000, MYR: 200, NOK: 300, NZD: 50,
  PLN: 200, RON: 200, SEK: 300, SGD: 50, THB: 1000,
}

export function stripeMinimumMinor(currency: string): number {
  return STRIPE_MINIMUM_CHARGE[currency.toUpperCase()] ?? 1
}

/**
 * Why an amount can't be taken by card, in words for a visitor, or null when it can: free
 * (nothing to charge) or under the smallest charge.
 */
export function chargeTooSmallProblem(totalMinor: number, currency: string, locale?: string): string | null {
  // Free downloads skip the card payment (see startShopCheckout); free posted goods can't.
  if (totalMinor <= 0) return 'Free items that need posting or collecting can\'t be ordered online. Please contact the shop.'
  const min = stripeMinimumMinor(currency)
  if (totalMinor >= min) return null
  return `The smallest order we can take by card is ${formatMoney(min, currency, locale)}. Please add something else to your basket.`
}

/**
 * A price for display: "£12" for whole amounts, "£12.50" otherwise, in the given locale.
 * Blocks pass the site's language (useSiteLocale()), never the visitor's, because they're
 * server-rendered and cached: a viewer-dependent format differs between the server and the
 * browser (a hydration mismatch) and between visitors sharing one cached page.
 * Import-free, so the app can use it too.
 */
export function formatAmount(amount: number, currency: string, locale = 'en'): string {
  const code = (currency || '').toUpperCase()
  try {
    return new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: code,
      minimumFractionDigits: Number.isInteger(amount) ? 0 : undefined,
    }).format(amount)
  }
  catch {
    return `${amount} ${code}`.trim()
  }
}

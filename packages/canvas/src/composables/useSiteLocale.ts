import { computed, inject, type ComputedRef } from 'vue'
import { businessContextKey } from '../utils/business-context'

/**
 * The site's language for formatting dates and prices in blocks — provided by the app root
 * with the business context. Never the visitor's (`undefined` / navigator.language) in a
 * server-rendered block: the server formats en-US, so other visitors' browsers would render
 * different text (a hydration mismatch), and the cached page would vary by who loaded it.
 */
export function useSiteLocale(): ComputedRef<string> {
  const business = inject(businessContextKey, null)
  return computed(() => business?.value.locale || 'en')
}

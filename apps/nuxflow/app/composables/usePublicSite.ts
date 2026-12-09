import type { PublicSite } from '#shared/lib/public-site-types'

/**
 * Shared public-site fetch composable. Uses a single canonical key (`nuxflow-public-site`)
 * and `getCachedData` so SSR renders and client-side SPA navigations never dispatch
 * duplicate `/api/public/site` requests or bloat the serialized HTML payload.
 */
export function usePublicSite(opts?: { server?: boolean }) {
  return useFetch<PublicSite>('/api/public/site', {
    key: 'nuxflow-public-site',
    headers: useRequestHeaders(['host']),
    getCachedData: (key, nuxtApp, ctx) => (ctx.cause === 'refresh:manual' ? undefined : nuxtApp.payload.data[key] ?? nuxtApp.static.data[key]),
    ...opts,
  })
}

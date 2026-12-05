import { defineEventHandler, setHeader } from 'h3'
import { eq } from 'drizzle-orm'
import { useRuntimeConfig } from 'nitropack/runtime'
import { sites } from '@nuxflow/db/schema'
import { useReplicaDb } from '../utils/db'
import { withEdgeCache } from '../utils/edge-cache'
import { buildMerchantFeed } from '../utils/merchant-feed'
import { notFound } from '../utils/response'
import { getSeoSettings, siteBaseUrl } from '../utils/seo'
import { getShopSettingsFromDb } from '../utils/shop'
import { requireSiteId } from '../utils/site-context'

// The shop's products for Google Merchant Center (free listings in Google Shopping), see
// server/utils/merchant-feed.ts. 404 while the shop is off. Edge-cached like the other
// feeds and purged with them when content changes.
export default defineEventHandler(async (event) => {
  const siteId = requireSiteId(event)
  setHeader(event, 'Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400')
  const xml = await withEdgeCache(event, 3600, async () => {
    const db = useReplicaDb(event)
    const [shop, seo, site] = await Promise.all([
      getShopSettingsFromDb(db, siteId),
      getSeoSettings(db, siteId),
      db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { domain: true } }),
    ])
    if (!shop.enabled) return null
    const baseUrl = siteBaseUrl(seo, site?.domain, useRuntimeConfig().public.siteUrl as string)
    return buildMerchantFeed(db, siteId, baseUrl, shop)
  })
  if (!xml) throw notFound('This site has no shop')
  setHeader(event, 'Content-Type', 'application/xml; charset=utf-8')
  return xml
})

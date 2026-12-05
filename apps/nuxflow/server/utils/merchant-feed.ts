import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import { contentItems, contentTypes, products, productVariants, sites } from '@nuxflow/db/schema'
import type { Db } from './db'
import { IN_LIST_CHUNK } from './db-helpers'
import { chunk } from '../../shared/lib/array'
import { currencyDecimals, fromMinorUnits } from '../../shared/lib/money'
import { sellableVariants, shippingRatesFor, stockState, variantLabel, type ShopSettings } from '../../shared/lib/shop'
import { absoluteUrl } from './media-url'
import { publicPathForItem } from './seo'
import { escXml, cdataSafe } from './xml'

/**
 * /products.xml (SEO audit C12): the shop's products in Google Merchant Center's feed
 * format (RSS 2.0 with the g: namespace), for free listings in Google Shopping. Add the
 * address in Merchant Center as a scheduled fetch.
 *
 * One <item> per variant on sale, grouped by g:item_group_id when a product has several.
 * Downloads are left out: Google's Shopping policies don't allow most digital goods.
 * Published, public originals only (translations share their original's products). No
 * GTIN/brand is stored, so every item says `identifier_exists: no` — right for things a
 * shop makes itself; a reseller would need GTINs, which is a later addition.
 */

/** Google's limits: 150 characters of title, 5,000 of description, 10 extra images. */
const TITLE_MAX = 150
const DESCRIPTION_MAX = 5000
const EXTRA_IMAGES_MAX = 10

export async function buildMerchantFeed(db: Db, siteId: string, baseUrl: string, shop: Pick<ShopSettings, 'currency' | 'shippingCountries' | 'deliveryOptions'>): Promise<string> {
  const site = await db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { name: true } })
  const items = await db.select({
    id: contentItems.id,
    title: contentItems.title,
    slug: contentItems.slug,
    excerpt: contentItems.excerpt,
    seoDescription: contentItems.seoDescription,
    ogImage: contentItems.ogImage,
  })
    .from(contentItems)
    .innerJoin(contentTypes, eq(contentTypes.id, contentItems.typeId))
    .where(and(
      eq(contentItems.siteId, siteId),
      eq(contentItems.status, 'published'),
      eq(contentItems.visibility, 'public'),
      isNull(contentItems.sourceItemId),
      eq(contentTypes.slug, 'product'),
    ))
    .orderBy(asc(contentItems.id))

  const ids = items.map(i => i.id)
  const productRows: (typeof products.$inferSelect)[] = []
  const variantRows: (typeof productVariants.$inferSelect)[] = []
  for (const part of chunk(ids, IN_LIST_CHUNK)) {
    const [p, v] = await Promise.all([
      db.select().from(products).where(and(eq(products.siteId, siteId), inArray(products.contentItemId, part))),
      db.select().from(productVariants).where(and(eq(productVariants.siteId, siteId), inArray(productVariants.contentItemId, part))).orderBy(asc(productVariants.sortOrder)),
    ])
    productRows.push(...p)
    variantRows.push(...v)
  }
  const productById = new Map(productRows.map(p => [p.contentItemId, p]))
  const variantsById = new Map<string, typeof variantRows>()
  for (const v of variantRows) variantsById.set(v.contentItemId, [...(variantsById.get(v.contentItemId) ?? []), v])

  const decimals = currencyDecimals(shop.currency)
  const money = (minor: number) => `${fromMinorUnits(minor, shop.currency).toFixed(decimals)} ${shop.currency}`

  const out: string[] = []
  for (const item of items) {
    const product = productById.get(item.id)
    if (!product) continue
    const variants = sellableVariants(variantsById.get(item.id) ?? []).filter(v => v.kind === 'physical')
    if (!variants.length) continue
    const link = escXml(`${baseUrl}${publicPathForItem({ slug: item.slug }, '')}`)
    const description = truncate(item.seoDescription || item.excerpt || item.title, DESCRIPTION_MAX)
    const images = [item.ogImage, ...product.images.map(i => i.url)].filter((u): u is string => Boolean(u)).map(u => absoluteUrl(u, baseUrl))
    const grouped = variants.length > 1

    for (const v of variants) {
      const label = variantLabel(v.options)
      const title = truncate(label ? `${item.title} – ${label}` : item.title, TITLE_MAX)
      const own = v.imageUrl ? absoluteUrl(v.imageUrl, baseUrl) : null
      const main = own ?? images[0] ?? null
      const extra = images.filter(u => u !== main).slice(0, EXTRA_IMAGES_MAX)
      const onSale = v.compareAtMinor !== null && v.compareAtMinor > v.priceMinor
      const rates = shop.shippingCountries.length
        ? shippingRatesFor({ shippingCountries: shop.shippingCountries, deliveryOptions: shop.deliveryOptions }, v.priceMinor)
        : []
      const fields = [
        tag('g:id', v.sku || v.id),
        grouped ? tag('g:item_group_id', item.id) : '',
        `<g:title><![CDATA[${cdataSafe(title)}]]></g:title>`,
        `<g:description><![CDATA[${cdataSafe(description)}]]></g:description>`,
        tag('g:link', link, false),
        main ? tag('g:image_link', main) : '',
        ...extra.map(u => tag('g:additional_image_link', u)),
        tag('g:availability', stockState(v.stock) === 'out' ? 'out_of_stock' : 'in_stock'),
        tag('g:price', money(onSale ? v.compareAtMinor! : v.priceMinor)),
        onSale ? tag('g:sale_price', money(v.priceMinor)) : '',
        tag('g:condition', 'new'),
        tag('g:identifier_exists', 'no'),
        v.weightGrams ? tag('g:shipping_weight', `${v.weightGrams} g`) : '',
        ...rates.flatMap(r => r.countries.map(c => `<g:shipping><g:country>${escXml(c)}</g:country><g:price>${escXml(money(r.rateMinor))}</g:price></g:shipping>`)),
      ].filter(Boolean)
      out.push(`    <item>\n      ${fields.join('\n      ')}\n    </item>`)
    }
  }

  const name = site?.name || 'Shop'
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">
  <channel>
    <title>${escXml(name)}</title>
    <link>${escXml(baseUrl)}</link>
    <description>${escXml(`Products from ${name}`)}</description>
${out.join('\n')}
  </channel>
</rss>`
}

function tag(name: string, value: string, escape = true): string {
  return `<${name}>${escape ? escXml(value) : value}</${name}>`
}

function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1).trimEnd()}…`
}

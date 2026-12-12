import { IN_LIST_CHUNK, containsText } from './db-helpers'
import { chunk } from '../../shared/lib/array'
import type { H3Event } from 'h3'
import { and, asc, desc, eq, inArray, isNull, notInArray, sql } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { z } from 'zod'
import { contentItems, contentTaxonomyTerms, contentTypes, products, productVariants, taxonomies, taxonomyTerms } from '@nuxflow/db/schema'
import { MAX_OPTION_VALUES, MAX_OPTIONS, MAX_VARIANTS, priceLabel, productProblem, sellableVariants, shippingRatesFor, stockMessage, stockState, variantLabel, type ShopSettings, type StockState } from '../../shared/lib/shop'
import { currencyDecimals, formatMoney, fromMinorUnits } from '../../shared/lib/money'
import type { Db } from './db'
import { assertWithinPlan } from './hosting-plans'
import { assertPlanIncludesShop } from './shop'
import { publicPathForItem } from './seo'
import { activeDownloadsProblem } from './shop-downloads'
import type { EditorProduct, PublicProduct, PublicVariant } from '../../shared/lib/product-types'

export type { PublicProduct, PublicVariant }

/**
 * A product's options, variants and extra images (the side tables in schema/shop.ts). The
 * editor saves them with the post, as `product` on content POST/PATCH, like `termIds`.
 */

export type ProductRow = typeof products.$inferSelect
export type VariantRow = typeof productVariants.$inferSelect

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/

const optionText = z.string().trim().min(1).max(60)

export const productInputSchema = z.object({
  optionNames: z.array(optionText).max(MAX_OPTIONS),
  images: z.array(z.object({ url: z.string().trim().min(1).max(2048), alt: z.string().max(300).optional() })).max(30),
  variants: z.array(z.object({
    // Made by the editor, so an autosave in flight can't create the same variant twice.
    id: z.string().regex(ULID_RE, 'Each variant needs an id'),
    sku: z.string().trim().max(64).nullish(),
    options: z.array(optionText).max(MAX_OPTIONS),
    priceMinor: z.number().int().min(0).max(100_000_000),
    compareAtMinor: z.number().int().min(1).max(100_000_000).nullish(),
    // Null: not tracked.
    stock: z.number().int().min(0).max(10_000_000).nullable(),
    // What the editor last loaded. A change is applied as a difference from it, so stock
    // taken by a sale while the editor was open isn't put back by the next autosave.
    stockWas: z.number().int().min(0).nullable().optional(),
    weightGrams: z.number().int().min(0).max(1_000_000).nullish(),
    kind: z.enum(['physical', 'digital']),
    imageUrl: z.string().trim().max(2048).nullish(),
    isActive: z.boolean(),
  })).min(1).max(MAX_VARIANTS),
})

export type ProductInput = z.infer<typeof productInputSchema>

/** What a new product starts with: one variant, no options. */
export function defaultProductInput(id: string): ProductInput {
  return { optionNames: [], images: [], variants: [{ id, sku: null, options: [], priceMinor: 0, compareAtMinor: null, stock: null, weightGrams: null, kind: 'physical', imageUrl: null, isActive: true }] }
}

export async function loadProduct(db: Db, siteId: string, itemId: string): Promise<{ product: ProductRow | null; variants: VariantRow[] }> {
  const [product, variants] = await Promise.all([
    db.query.products.findFirst({ where: and(eq(products.contentItemId, itemId), eq(products.siteId, siteId)) }),
    db.query.productVariants.findMany({
      where: and(eq(productVariants.contentItemId, itemId), eq(productVariants.siteId, siteId)),
      orderBy: [asc(productVariants.sortOrder), asc(productVariants.id)],
    }),
  ])
  return { product: product ?? null, variants }
}

/** The editor's view of a product (GET /api/v1/content/:id), or null for a non-product. */
export function productForEditor(loaded: { product: ProductRow | null; variants: VariantRow[] }): EditorProduct | null {
  if (!loaded.product) return null
  return {
    optionNames: loaded.product.optionNames,
    images: loaded.product.images,
    variants: loaded.variants.map(v => ({
      id: v.id,
      sku: v.sku,
      options: v.options,
      priceMinor: v.priceMinor,
      compareAtMinor: v.compareAtMinor,
      stock: v.stock,
      weightGrams: v.weightGrams,
      kind: v.kind,
      imageUrl: v.imageUrl,
      isActive: v.isActive,
      // A download's file (uploaded on its own, not saved with the post).
      fileName: v.fileName,
      fileSize: v.fileSize,
    })),
  }
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

export interface ProductSavePlan {
  changed: boolean
  statements: BatchItem<'sqlite'>[]
  /** Download files of variants this save removes, to delete once it has gone through. */
  filesToDelete: string[]
}

/**
 * Works out the writes that bring a product's stored data to `input`, or none when nothing
 * differs (autosave sends the whole form every few seconds). Throws a validation error the
 * editor shows as is. A product's first save checks the plan includes the shop and has room.
 */
export async function planProductSave(event: H3Event, db: Db, siteId: string, itemId: string, input: ProductInput): Promise<ProductSavePlan> {
  const problem = productProblem(input.optionNames, input.variants.map(v => ({ ...v, sku: v.sku ?? null, compareAtMinor: v.compareAtMinor ?? null })))
  if (problem) validationError(problem)
  const tooManyValues = input.optionNames.some((_, i) => new Set(input.variants.map(v => v.options[i]?.toLowerCase())).size > MAX_OPTION_VALUES)
  if (tooManyValues) validationError(`An option can have up to ${MAX_OPTION_VALUES} values.`)

  const existing = await loadProduct(db, siteId, itemId)
  if (!existing.product) {
    await assertPlanIncludesShop(event)
    await assertWithinPlan(event, 'products')
  }

  const known = new Map(existing.variants.map(v => [v.id, v]))
  const fresh = input.variants.filter(v => !known.has(v.id)).map(v => v.id)
  if (fresh.length) {
    // Ids are global, so one sent for another product (or site) must not take that row over.
    // Chunked: up to MAX_VARIANTS (100) ids, and D1 allows 100 bound parameters per query.
    const taken = (await Promise.all(chunk(fresh, IN_LIST_CHUNK).map(ids =>
      db.select({ id: productVariants.id }).from(productVariants).where(inArray(productVariants.id, ids)),
    ))).flat()
    if (taken.length) validationError('A variant id is already in use. Reload the editor and try again.')
  }
  const skus = input.variants.map(v => v.sku?.trim()).filter((s): s is string => Boolean(s))
  if (skus.length) {
    const clash = (await Promise.all(chunk(skus, IN_LIST_CHUNK).map(part => db.select({ sku: productVariants.sku }).from(productVariants)
      .where(and(eq(productVariants.siteId, siteId), inArray(productVariants.sku, part), sql`${productVariants.contentItemId} <> ${itemId}`))
      .limit(1)))).flat()
    if (clash[0]) validationError(`Another product already uses the SKU ${clash[0].sku}.`)
  }

  const now = new Date().toISOString()
  const statements: BatchItem<'sqlite'>[] = []
  let changed = !existing.product

  if (!existing.product) {
    statements.push(db.insert(products).values({ contentItemId: itemId, siteId, optionNames: input.optionNames, images: input.images }))
  }
  else if (!same(existing.product.optionNames, input.optionNames) || !same(existing.product.images, input.images)) {
    changed = true
    statements.push(db.update(products).set({ optionNames: input.optionNames, images: input.images, updatedAt: now })
      .where(and(eq(products.contentItemId, itemId), eq(products.siteId, siteId))))
  }

  input.variants.forEach((v, sortOrder) => {
    const fields = {
      sku: v.sku?.trim() || null,
      options: v.options,
      priceMinor: v.priceMinor,
      compareAtMinor: v.compareAtMinor ?? null,
      weightGrams: v.weightGrams ?? null,
      kind: v.kind,
      imageUrl: v.imageUrl?.trim() || null,
      isActive: v.isActive,
      sortOrder,
    }
    const old = known.get(v.id)
    if (!old) {
      changed = true
      statements.push(db.insert(productVariants).values({ id: v.id, siteId, contentItemId: itemId, stock: v.stock, ...fields }))
      return
    }
    const fieldsChanged = (Object.keys(fields) as (keyof typeof fields)[]).some(k => !same(fields[k], old[k]))
    const was = v.stockWas !== undefined ? v.stockWas : old.stock
    const stockChanged = v.stock !== was
    if (!fieldsChanged && !stockChanged) return
    changed = true
    let stock: VariantRow['stock'] | ReturnType<typeof sql> | undefined
    if (stockChanged) {
      // Tracked before and after: move by the editor's difference, whatever sales did meanwhile.
      stock = v.stock !== null && was !== null
        ? sql`case when ${productVariants.stock} is null then ${v.stock} else max(0, ${productVariants.stock} + ${v.stock - was}) end`
        : v.stock
    }
    statements.push(db.update(productVariants)
      .set({ ...fields, ...(stock !== undefined ? { stock } : {}), updatedAt: now })
      .where(and(eq(productVariants.id, v.id), eq(productVariants.siteId, siteId), eq(productVariants.contentItemId, itemId))))
  })

  const keep = input.variants.map(v => v.id)
  const removed = existing.variants.filter(v => !keep.includes(v.id))
  if (removed.length) {
    const problem = await activeDownloadsProblem(event, { variantIds: removed.map(v => v.id) }, 'remove that variant')
    if (problem) conflict(problem, { code: 'active_downloads' })
    changed = true
    statements.push(db.delete(productVariants).where(and(eq(productVariants.contentItemId, itemId), eq(productVariants.siteId, siteId), notInArray(productVariants.id, keep))))
  }
  return { changed, statements, filesToDelete: removed.map(v => v.fileKey).filter((k): k is string => Boolean(k)) }
}

// ── What visitors see ───────────────────────────────────────────────────────

/** Whether a variant can be bought now. Downloads never run out, whatever stock number they kept from being posted goods. */
function isAvailable(v: Pick<VariantRow, 'kind' | 'stock'>): boolean {
  return v.kind === 'digital' || stockState(v.stock) !== 'out'
}

export function toPublicProduct(
  itemId: string,
  loaded: { product: ProductRow | null; variants: VariantRow[] },
  shop: { currency: string; pricesIncludeTax: boolean } & Partial<Pick<ShopSettings, 'shippingCountries' | 'deliveryOptions'>>,
  locale?: string,
): PublicProduct | null {
  if (!loaded.product) return null
  const variants = sellableVariants(loaded.variants).map(v => ({
    id: v.id,
    sku: v.sku || null,
    options: v.options,
    label: variantLabel(v.options),
    priceMinor: v.priceMinor,
    compareAtMinor: v.compareAtMinor,
    price: formatMoney(v.priceMinor, shop.currency, locale),
    amount: fromMinorUnits(v.priceMinor, shop.currency).toFixed(currencyDecimals(shop.currency)),
    compareAt: v.compareAtMinor ? formatMoney(v.compareAtMinor, shop.currency, locale) : null,
    kind: v.kind,
    imageUrl: v.imageUrl,
    available: isAvailable(v),
  }))
  return {
    id: itemId,
    currency: shop.currency,
    pricesIncludeTax: shop.pricesIncludeTax,
    optionNames: loaded.product.optionNames,
    images: loaded.product.images,
    variants,
    priceLabel: priceLabel(loaded.variants, shop.currency, locale),
    available: variants.some(v => v.available),
    ...publicShippingRates(variants, shop),
  }
}

function publicShippingRates(
  variants: { priceMinor: number; kind: 'physical' | 'digital' }[],
  shop: { currency: string } & Partial<Pick<ShopSettings, 'shippingCountries' | 'deliveryOptions'>>,
): Pick<PublicProduct, 'shippingRates'> {
  const posted = variants.filter(v => v.kind === 'physical')
  if (!posted.length || !shop.shippingCountries?.length || !shop.deliveryOptions) return {}
  const lowest = Math.min(...posted.map(v => v.priceMinor))
  const rates = shippingRatesFor({ shippingCountries: shop.shippingCountries, deliveryOptions: shop.deliveryOptions }, lowest)
  if (!rates.length) return {}
  const decimals = currencyDecimals(shop.currency)
  return { shippingRates: rates.map(r => ({ amount: fromMinorUnits(r.rateMinor, shop.currency).toFixed(decimals), countries: r.countries })) }
}

/** Live stock for a product page (which is cached whole), without saying how many are left unless few are. */
/** The product page's quantity picker never goes above this. */
const MAX_PICKER_QUANTITY = 20

export async function liveStock(db: Db, siteId: string, itemId: string): Promise<{ id: string; state: StockState; message: string; max: number }[]> {
  const variants = await db.select({ id: productVariants.id, stock: productVariants.stock, kind: productVariants.kind })
    .from(productVariants)
    .innerJoin(contentItems, and(eq(contentItems.id, productVariants.contentItemId), eq(contentItems.siteId, siteId)))
    .where(and(
      eq(productVariants.contentItemId, itemId),
      eq(productVariants.siteId, siteId),
      eq(productVariants.isActive, true),
      eq(contentItems.status, 'published'),
      eq(contentItems.visibility, 'public'),
    ))
  // `max` caps the quantity picker (QA GAP-015: it offered more than was left). It gives the
  // exact count only when the message already does ("Only 3 left"); otherwise it's the
  // picker's own 20, so stock numbers stay private and the basket still has the last word.
  return variants.map(v => ({
    id: v.id,
    state: v.kind === 'digital' ? 'in_stock' : stockState(v.stock),
    message: stockMessage(v.stock, v.kind),
    max: v.kind !== 'digital' && v.stock !== null && stockState(v.stock) !== 'in_stock' ? Math.max(0, v.stock) : MAX_PICKER_QUANTITY,
  }))
}

export interface ProductCard {
  id: string
  title: string
  path: string
  excerpt: string | null
  image: string | null
  price: string
  compareAt: string | null
  available: boolean
  variantId: string | null
  variantLabel: string | null
}

/**
 * Published public products for the Products and Product blocks, newest first: all of them,
 * one collection's (sub-collections included), or the ones named by slug.
 */
/** How a product list is ordered. */
export type ProductSort = 'newest' | 'price-asc' | 'price-desc' | 'name'

export interface ProductListQuery {
  limit: number
  /** Products skipped first, for page 2 onwards. */
  offset?: number
  collection?: string
  slugs?: string[]
  sort?: ProductSort
  /** Words in the product's name or summary. */
  search?: string
  currency: string
  locale: string
}

/**
 * One page of the shop's published products, with how many there are in all (for paging).
 * Products with nothing on sale aren't counted or shown.
 */
export async function listProductPage(db: Db, siteId: string, opts: ProductListQuery): Promise<{ cards: ProductCard[]; total: number }> {
  const none = { cards: [], total: 0 }
  const type = await db.query.contentTypes.findFirst({ where: and(eq(contentTypes.siteId, siteId), eq(contentTypes.slug, 'product')), columns: { id: true } })
  if (!type) return none
  let termIds: string[] | null = null
  if (opts.collection) {
    const terms = await db.select({ id: taxonomyTerms.id, parentId: taxonomyTerms.parentId, slug: taxonomyTerms.slug })
      .from(taxonomyTerms)
      .innerJoin(taxonomies, eq(taxonomies.id, taxonomyTerms.taxonomyId))
      .where(and(eq(taxonomies.siteId, siteId), eq(taxonomies.slug, 'collection')))
    const root = terms.find(t => t.slug === opts.collection)
    if (!root) return none
    // The collection and everything under it; the walk can't loop, as each term is visited once.
    const ids = new Set([root.id])
    for (let grew = true; grew;) {
      grew = false
      for (const t of terms) if (t.parentId && ids.has(t.parentId) && !ids.has(t.id)) { ids.add(t.id); grew = true }
    }
    termIds = [...ids]
  }
  // The cheapest active variant: what a product is sorted by, and whether it's on sale at all.
  const fromPrice = sql<number | null>`(select min(${productVariants.priceMinor}) from ${productVariants} where ${productVariants.contentItemId} = ${contentItems.id} and ${productVariants.siteId} = ${siteId} and ${productVariants.isActive} = 1)`
  const words = (opts.search ?? '').trim().split(/\s+/).filter(Boolean).slice(0, 5)
  const where = and(
    eq(contentItems.siteId, siteId),
    eq(contentItems.typeId, type.id),
    eq(contentItems.status, 'published'),
    eq(contentItems.visibility, 'public'),
    isNull(contentItems.sourceItemId),
    sql`${fromPrice} is not null`,
    opts.slugs?.length ? inArray(contentItems.slug, opts.slugs) : undefined,
    termIds ? inArray(contentItems.id, db.select({ id: contentTaxonomyTerms.contentItemId }).from(contentTaxonomyTerms).where(inArray(contentTaxonomyTerms.termId, termIds))) : undefined,
    ...words.map(w => containsText([contentItems.title, contentItems.excerpt], w)),
  )
  const order = {
    'newest': [desc(contentItems.publishedAt), desc(contentItems.id)],
    'price-asc': [asc(fromPrice), desc(contentItems.publishedAt), desc(contentItems.id)],
    'price-desc': [desc(fromPrice), desc(contentItems.publishedAt), desc(contentItems.id)],
    'name': [sql`${contentItems.title} collate nocase`, desc(contentItems.id)],
  }[opts.sort ?? 'newest']
  const [items, [{ total } = { total: 0 }]] = await Promise.all([
    db.select({ id: contentItems.id, title: contentItems.title, slug: contentItems.slug, excerpt: contentItems.excerpt, ogImage: contentItems.ogImage })
      .from(contentItems)
      .where(where)
      .orderBy(...order)
      .limit(opts.limit)
      .offset(opts.offset ?? 0),
    db.select({ total: sql<number>`count(*)` }).from(contentItems).where(where),
  ])
  if (!items.length) return { cards: [], total: Number(total) }
  const variants = await db.query.productVariants.findMany({
    where: and(eq(productVariants.siteId, siteId), inArray(productVariants.contentItemId, items.map(i => i.id)), eq(productVariants.isActive, true)),
  })
  const cards = items.map((item) => {
    const own = variants.filter(v => v.contentItemId === item.id)
    const cheapest = own.slice().sort((a, b) => a.priceMinor - b.priceMinor)[0]
    return {
      id: item.id,
      title: item.title,
      path: publicPathForItem({ slug: item.slug }, opts.locale),
      excerpt: item.excerpt,
      image: item.ogImage,
      price: priceLabel(own, opts.currency, opts.locale),
      compareAt: cheapest?.compareAtMinor ? formatMoney(cheapest.compareAtMinor, opts.currency, opts.locale) : null,
      available: own.some(isAvailable),
      // One thing to buy, so a block can put it straight in the basket.
      variantId: own.length === 1 ? own[0]!.id : null,
      variantLabel: own.length === 1 ? variantLabel(own[0]!.options) : null,
      hasVariants: own.length > 0,
    }
  })
  // A product with nothing on sale isn't shown.
  const shown = cards.filter(c => c.hasVariants).map(({ hasVariants: _, ...card }) => card)
  return {
    cards: opts.slugs?.length ? opts.slugs.map(s => shown.find(c => c.path === publicPathForItem({ slug: s }, opts.locale))).filter((c): c is ProductCard => Boolean(c)) : shown,
    total: Number(total),
  }
}

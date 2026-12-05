import { describe, it, expect } from 'vitest'
import { addToBasket, basketTotals, deliveryOptionsFor, deliveryOptionsProblem, deliveryPrice, MAX_LINE_QUANTITY, shippingRatesFor, optionCombinations, priceLabel, productProblem, sameOptions, stockMessage, stockState, variantLabel } from '../../shared/lib/shop'

const v = (options: string[], over: Partial<{ sku: string | null; priceMinor: number; compareAtMinor: number | null }> = {}) => ({ options, sku: null, priceMinor: 1000, compareAtMinor: null, ...over })

describe('options and variants', () => {
  it('makes every combination, in reading order', () => {
    expect(optionCombinations([['S', 'M'], ['Red', 'Blue']])).toEqual([['S', 'Red'], ['S', 'Blue'], ['M', 'Red'], ['M', 'Blue']])
    expect(optionCombinations([])).toEqual([[]])
  })

  it('names a variant by its values', () => {
    expect(variantLabel(['M', 'Blue'])).toBe('M / Blue')
    expect(variantLabel([])).toBe('')
  })

  it('treats case and spacing as the same variant', () => {
    expect(sameOptions(['M ', 'blue'], ['m', 'Blue'])).toBe(true)
    expect(sameOptions(['M'], ['L'])).toBe(false)
  })

  it('finds what\'s wrong with a product before it\'s saved', () => {
    expect(productProblem([], [v([])])).toBeNull()
    expect(productProblem(['Size'], [v(['S']), v(['M'])])).toBeNull()
    expect(productProblem(['Size', 'size'], [v(['S', 'S'])])).toMatch(/same name/)
    expect(productProblem(['Size'], [v([])])).toMatch(/value for each option/)
    expect(productProblem(['Size'], [v(['S']), v(['s'])])).toMatch(/both "S"/)
    expect(productProblem([], [v([], { compareAtMinor: 900 })])).toMatch(/"was" price/)
    expect(productProblem(['Size'], [v(['S'], { sku: 'A' }), v(['M'], { sku: 'a' })])).toMatch(/same SKU/)
    expect(productProblem([], [])).toMatch(/at least one variant/)
  })
})

describe('prices and stock shown', () => {
  it('says "From" only when variants differ, and ignores ones off sale', () => {
    expect(priceLabel([{ priceMinor: 1200, isActive: true }, { priceMinor: 1200, isActive: true }], 'GBP')).toBe('£12.00')
    expect(priceLabel([{ priceMinor: 1500, isActive: true }, { priceMinor: 1200, isActive: true }], 'GBP')).toBe('From £12.00')
    expect(priceLabel([{ priceMinor: 900, isActive: false }, { priceMinor: 1200, isActive: true }], 'GBP')).toBe('£12.00')
    expect(priceLabel([{ priceMinor: 900, isActive: false }], 'GBP')).toBe('')
  })

  it('only says how many are left when few are', () => {
    expect(stockState(null)).toBe('in_stock')
    expect(stockState(0)).toBe('out')
    expect(stockState(3)).toBe('low')
    expect(stockState(50)).toBe('in_stock')
    expect(stockMessage(2)).toBe('Only 2 left')
    expect(stockMessage(0, 'digital')).toBe('In stock')
  })
})

describe('the basket', () => {
  const shipping = { rateMinor: 395, perKgMinor: 0, freeOverMinor: 5000 }

  it('charges delivery only when something is posted, and not over the free threshold', () => {
    expect(basketTotals([{ quantity: 2, unitMinor: 1000, isDigital: false }], shipping)).toEqual({ subtotalMinor: 2000, needsShipping: true, shippingMinor: 395, weightGrams: 0 })
    expect(basketTotals([{ quantity: 5, unitMinor: 1000, isDigital: false }], shipping)).toMatchObject({ shippingMinor: 0 })
    expect(basketTotals([{ quantity: 1, unitMinor: 800, isDigital: true }], shipping)).toEqual({ subtotalMinor: 800, needsShipping: false, shippingMinor: 0, weightGrams: 0 })
    expect(basketTotals([{ quantity: 1, unitMinor: 9000, isDigital: false }], { rateMinor: 395, perKgMinor: 0, freeOverMinor: null })).toMatchObject({ shippingMinor: 395 })
    expect(basketTotals([{ quantity: 1, unitMinor: 9000, isDigital: false }], null)).toMatchObject({ needsShipping: true, shippingMinor: 0 })
  })

  it('adds each started kilogram of what is posted, downloads weighing nothing', () => {
    const byWeight = { rateMinor: 300, perKgMinor: 150, freeOverMinor: null }
    const totals = basketTotals([
      { quantity: 3, unitMinor: 1000, isDigital: false, weightGrams: 400 },
      { quantity: 1, unitMinor: 500, isDigital: true, weightGrams: 5000 },
      { quantity: 1, unitMinor: 500, isDigital: false, weightGrams: null },
    ], byWeight)
    expect(totals).toMatchObject({ weightGrams: 1200, shippingMinor: 300 + 2 * 150 })
    expect(deliveryPrice(byWeight, 0, 0)).toBe(300)
    expect(deliveryPrice(byWeight, 0, 1000)).toBe(450)
    expect(deliveryPrice(byWeight, 0, 1001)).toBe(600)
  })

  it('offers each country only its own delivery options, and checks every country has one', () => {
    const shop = {
      shippingCountries: ['GB', 'US', 'IE'],
      deliveryOptions: [
        { id: 'uk', label: 'Standard', countries: ['GB'], rateMinor: 395, perKgMinor: 0, freeOverMinor: null },
        { id: 'express', label: 'Express', countries: ['GB'], rateMinor: 995, perKgMinor: 0, freeOverMinor: null },
        { id: 'world', label: 'International', countries: ['US', 'IE'], rateMinor: 1500, perKgMinor: 0, freeOverMinor: null },
      ],
    }
    expect(deliveryOptionsFor(shop, 'GB').map(o => o.id)).toEqual(['uk', 'express'])
    expect(deliveryOptionsFor(shop, 'US').map(o => o.id)).toEqual(['world'])
    expect(deliveryOptionsFor(shop, 'FR')).toEqual([])
    expect(deliveryOptionsProblem(shop)).toBeNull()
    expect(deliveryOptionsProblem({ ...shop, shippingCountries: ['GB', 'US', 'IE', 'FR'] })).toMatch(/No delivery option covers FR/)
    expect(deliveryOptionsProblem({ ...shop, shippingCountries: ['GB'] })).toMatch(/isn't one of the countries you post to/)
    expect(deliveryOptionsProblem({ shippingCountries: ['GB'], deliveryOptions: [shop.deliveryOptions[0]!, shop.deliveryOptions[0]!] })).toMatch(/same id/)
  })

  it('works out the cheapest flat delivery rate per country for structured data', () => {
    const shop = {
      shippingCountries: ['GB', 'US', 'IE', 'FR'],
      deliveryOptions: [
        { id: 'uk', label: 'Standard', countries: ['GB'], rateMinor: 395, perKgMinor: 0, freeOverMinor: 2000 },
        { id: 'express', label: 'Express', countries: ['GB'], rateMinor: 995, perKgMinor: 0, freeOverMinor: null },
        { id: 'world', label: 'International', countries: ['US', 'IE'], rateMinor: 1500, perKgMinor: 0, freeOverMinor: null },
        { id: 'heavy', label: 'By weight', countries: ['FR'], rateMinor: 500, perKgMinor: 200, freeOverMinor: null },
      ],
    }
    // Under the free threshold: the cheapest flat GB option; FR (by weight only) is left out.
    expect(shippingRatesFor(shop, 1000)).toEqual([
      { rateMinor: 395, countries: ['GB'] },
      { rateMinor: 1500, countries: ['US', 'IE'] },
    ])
    // The lowest price already reaches the free threshold.
    expect(shippingRatesFor(shop, 2000)[0]).toEqual({ rateMinor: 0, countries: ['GB'] })
    expect(shippingRatesFor({ shippingCountries: [], deliveryOptions: shop.deliveryOptions }, 1000)).toEqual([])
  })

  it('merges the same variant into one line, within the most allowed', () => {
    const once = addToBasket([], { variantId: 'a', quantity: 2 })
    const twice = addToBasket(once, { variantId: 'a', quantity: 3 })
    expect(twice).toEqual([{ variantId: 'a', quantity: 5 }])
    expect(addToBasket(twice, { variantId: 'a', quantity: 99 })[0]!.quantity).toBe(MAX_LINE_QUANTITY)
    expect(addToBasket(twice, { variantId: 'b', quantity: 1 })).toHaveLength(2)
  })
})

describe('Product structured data', () => {
  it('gives one Offer for one variant and an AggregateOffer for several', async () => {
    const { buildPageJsonLd } = await import('../../app/utils/seo')
    const page = { title: 'Tote', url: 'https://shop.test/tote', type: { slug: 'product', name: 'Product' } }
    const one = buildPageJsonLd({ ...page, product: { currency: 'GBP', variants: [{ id: 'a', label: '', priceMinor: 1250, amount: '12.50', available: true }] } }, { name: 'Shop', base: 'https://shop.test' })
    expect(one[0]).toMatchObject({ '@type': 'Product', offers: { '@type': 'Offer', price: '12.50', priceCurrency: 'GBP', availability: 'https://schema.org/InStock' } })
    const many = buildPageJsonLd({ ...page, product: { currency: 'GBP', variants: [
      { id: 'a', label: 'L', priceMinor: 1500, amount: '15.00', available: false },
      { id: 'b', label: 'S', priceMinor: 1200, amount: '12.00', available: false },
    ] } }, { name: 'Shop', base: 'https://shop.test' })
    expect(many[0]).toMatchObject({ offers: { '@type': 'AggregateOffer', lowPrice: '12.00', highPrice: '15.00', offerCount: 2, availability: 'https://schema.org/OutOfStock' } })
  })
})

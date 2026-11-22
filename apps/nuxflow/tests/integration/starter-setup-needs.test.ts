import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { availabilityFeeds, classPasses, products } from '@nuxflow/db/schema'
import { ulid } from 'ulid'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedContentType, seedContentItem, seedSetting, seedTier } from '../helpers/seed'
import { blockTypesIn } from '../../shared/lib/starter-setup'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { siteSetupNeeds } = await import('../../server/utils/starters/setup-needs')

const canvas = (...types: string[]) => ({ type: 'canvas', blocks: types.map((type, i) => ({ id: `b${i}`, type, props: {} })) })

describe('siteSetupNeeds', () => {
  let siteId = ''
  let typeId = ''
  const event = () => createMockEvent({ siteId })
  const keys = async () => (await siteSetupNeeds(event(), siteId)).map(n => n.key)

  beforeAll(async () => {
    await initTestDb()
    const db = getCurrentTestDb()
    siteId = await seedSite(db)
    typeId = await seedContentType(db, siteId, { slug: 'page', name: 'Page' })
  })
  afterAll(teardownTestDb)

  it('is empty for a site whose pages use none of the blocks', async () => {
    await seedContentItem(getCurrentTestDb(), siteId, typeId, { title: 'About', content: canvas('canvas-text', 'canvas-hero') })
    expect(await keys()).toEqual([])
  })

  it('lists what published pages need, in order, naming the pages', async () => {
    const db = getCurrentTestDb()
    await seedContentItem(db, siteId, typeId, { title: 'Shop', content: canvas('canvas-products', 'canvas-hours') })
    await seedContentItem(db, siteId, typeId, { title: 'Classes', content: canvas('canvas-class-passes', 'canvas-availability') })
    // Drafts don't count.
    await seedContentItem(db, siteId, typeId, { title: 'Draft', status: 'draft', content: canvas('payments/memberships') })
    const needs = await siteSetupNeeds(event(), siteId)
    expect(needs.map(n => n.key)).toEqual(['shop', 'class-passes', 'payments', 'business-hours', 'availability'])
    expect(needs.find(n => n.key === 'payments')?.pages).toEqual(['Shop', 'Classes'])
    expect(needs.find(n => n.key === 'shop')?.to).toBe('/admin/shop')
  })

  it('finds blocks nested in columns and content stored as an encoded string', async () => {
    const db = getCurrentTestDb()
    await seedContentItem(db, siteId, typeId, {
      title: 'Join',
      content: JSON.stringify({ type: 'canvas', blocks: [{ id: 'c', type: 'canvas-columns', props: { columns: [{ blocks: [{ id: 'm', type: 'payments/memberships', props: {} }] }] } }] }),
    })
    expect(await keys()).toContain('memberships')
  })

  // Fresh sites, so the 30 s settings cache never hides a value seeded mid-test.
  async function siteWithEverythingSetUp(shopOn: boolean) {
    const db = getCurrentTestDb()
    const id = await seedSite(db, { domain: `s${ulid().toLowerCase()}.localhost` })
    const type = await seedContentType(db, id, { slug: 'page', name: 'Page' })
    const page = await seedContentItem(db, id, type, {
      title: 'Everything',
      content: canvas('canvas-products', 'payments/memberships', 'canvas-class-passes', 'canvas-hours', 'canvas-appointment', 'canvas-availability'),
    })
    await seedTier(db, id)
    await db.insert(classPasses).values({ id: ulid(), siteId: id, name: '10 classes', credits: 10, price: 90, currency: 'GBP' })
    await db.insert(availabilityFeeds).values({ id: ulid(), siteId: id, contentItemId: page, url: 'https://example.com/cal.ics' })
    await db.insert(products).values({ contentItemId: page, siteId: id })
    await seedSetting(db, id, 'business.profile', { hours: { mon: [{ open: '09:00', close: '17:00' }] } })
    await seedSetting(db, id, 'payments.stripe_secret_key', 'sk_test_x')
    await seedSetting(db, id, 'payments.stripe_webhook_secret', 'whsec_x')
    if (shopOn) await seedSetting(db, id, 'shop.enabled', true)
    return id
  }

  it('drops each need once it is met (the shop needs switching on as well as a product)', async () => {
    const shopOff = await siteWithEverythingSetUp(false)
    expect((await siteSetupNeeds(createMockEvent({ siteId: shopOff }), shopOff)).map(n => n.key)).toEqual(['shop'])
    const allDone = await siteWithEverythingSetUp(true)
    expect(await siteSetupNeeds(createMockEvent({ siteId: allDone }), allDone)).toEqual([])
  })
})

describe('blockTypesIn', () => {
  it('reads objects and JSON strings, and ignores junk', () => {
    expect([...blockTypesIn(canvas('canvas-hours'))]).toContain('canvas-hours')
    expect([...blockTypesIn(JSON.stringify(canvas('canvas-map')))]).toContain('canvas-map')
    expect(blockTypesIn('not json').size).toBe(0)
    expect(blockTypesIn(null).size).toBe(0)
  })
})

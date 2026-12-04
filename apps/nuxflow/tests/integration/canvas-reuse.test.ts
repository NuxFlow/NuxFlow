import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { products, productVariants, contentItems } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedContentItem, seedContentType, seedRole, seedSite, seedUser } from '../helpers/seed'
import listTemplatesHandler from '../../server/api/v1/canvas-templates/index.get'
import createTemplateHandler from '../../server/api/v1/canvas-templates/index.post'
import updateTemplateHandler from '../../server/api/v1/canvas-templates/[id].patch'
import deleteTemplateHandler from '../../server/api/v1/canvas-templates/[id].delete'
import duplicateContentHandler from '../../server/api/v1/content/[id]/duplicate.post'
import publicPageHandler from '../../server/api/public/pages/[...slug].get'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const SITE = 'site-canvas-reuse-01'
let editorId: string
let pageTypeId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'canvas-reuse.localhost' })
  editorId = await seedUser(db, { name: 'Editor', email: 'editor@canvas-reuse.test' })
  await seedRole(db, editorId, SITE, 'editor')
  pageTypeId = await seedContentType(db, SITE, { slug: 'page', name: 'Pages' })
})

afterAll(async () => {
  await teardownTestDb()
})

function editorEvent(opts: Parameters<typeof createMockEvent>[0] = {}): H3Event {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: editorId, email: 'editor@canvas-reuse.test', name: 'Editor' } },
    ...opts,
  })
}

describe('Canvas reuse (integration)', () => {
  it('saves, lists, updates, and resolves synced global blocks on public pages (with live updates)', async () => {
    const db = getCurrentTestDb()

    // Create a saved section, a page template, and a synced global block
    const section = await createTemplateHandler(editorEvent({
      method: 'POST',
      body: {
        name: 'Feature Grid',
        kind: 'section',
        blocks: [{ id: 's1', type: 'canvas-text', props: { content: '<p>Saved section</p>' } }],
      },
    })) as { id: string }

    const globalTpl = await createTemplateHandler(editorEvent({
      method: 'POST',
      body: {
        name: 'Promo Banner',
        kind: 'global',
        blocks: [{ id: 'g1', type: 'canvas-cta', props: { heading: 'Summer Sale 20%' } }],
      },
    })) as { id: string }

    const listedGlobals = await listTemplatesHandler(editorEvent({ method: 'GET', query: { kind: 'global' } })) as { templates: Array<{ id: string; name: string }> }
    expect(listedGlobals.templates.map(t => t.id)).toEqual([globalTpl.id])

    // Published page references the global block
    await seedContentItem(db, SITE, pageTypeId, {
      slug: 'landing',
      title: 'Landing',
      status: 'published',
      content: {
        type: 'canvas',
        blocks: [
          { id: 'ref1', type: 'canvas-global', props: { templateId: globalTpl.id, templateName: 'Promo Banner' } },
        ],
      },
    })

    const pub1 = await publicPageHandler(createMockEvent({ siteId: SITE, params: { slug: 'landing' } })) as {
      content: { blocks: Array<{ type: string; props: { heading: string } }> }
    }
    expect(pub1.content.blocks[0]?.type).toBe('canvas-cta')
    expect(pub1.content.blocks[0]?.props.heading).toBe('Summer Sale 20%')

    // Update the global block once -> public page immediately reflects the new heading
    await updateTemplateHandler(editorEvent({
      method: 'PATCH',
      params: { id: globalTpl.id },
      body: {
        blocks: [{ id: 'g1', type: 'canvas-cta', props: { heading: 'Autumn Sale 15%' } }],
      },
    }))

    const pub2 = await publicPageHandler(createMockEvent({ siteId: SITE, params: { slug: 'landing' } })) as {
      content: { blocks: Array<{ type: string; props: { heading: string } }> }
    }
    expect(pub2.content.blocks[0]?.props.heading).toBe('Autumn Sale 15%')

    // Delete saved section
    await deleteTemplateHandler(editorEvent({ method: 'DELETE', params: { id: section.id } }))
    const afterDel = await listTemplatesHandler(editorEvent({ method: 'GET', query: { kind: 'section' } })) as { templates: unknown[] }
    expect(afterDel.templates).toHaveLength(0)
  })

  it('duplicates a Canvas page as a draft with fresh block IDs and unique slug', async () => {
    const db = getCurrentTestDb()
    const origId = await seedContentItem(db, SITE, pageTypeId, {
      slug: 'services',
      title: 'Services',
      status: 'published',
      seoTitle: 'Our Services',
      content: {
        type: 'canvas',
        blocks: [{ id: 'orig-block-1', type: 'canvas-text', props: { content: '<p>Hello</p>' } }],
      },
    })

    const copy1 = await duplicateContentHandler(editorEvent({ method: 'POST', params: { id: origId } })) as { id: string; slug: string; title: string }
    expect(copy1.slug).toBe('services-copy')
    expect(copy1.title).toBe('Copy of Services')

    const [row1] = await db.select().from(contentItems).where(eq(contentItems.id, copy1.id))
    expect(row1?.status).toBe('draft')
    expect(row1?.seoTitle).toBe('Our Services')
    const blocks = (row1?.content as { blocks: Array<{ id: string }> }).blocks
    expect(blocks[0]?.id).toBeTruthy()
    expect(blocks[0]?.id).not.toBe('orig-block-1')

    // Duplicating again picks services-copy-2
    const copy2 = await duplicateContentHandler(editorEvent({ method: 'POST', params: { id: origId } })) as { slug: string }
    expect(copy2.slug).toBe('services-copy-2')
  })

  // The usual reason to copy an event is next week's session: its details come along.
  it("keeps an event's dates, place and bookings set-up, but not a cancelled notice", async () => {
    const db = getCurrentTestDb()
    const eventTypeId = await seedContentType(db, SITE, { slug: 'event', name: 'Events' })
    const origId = await seedContentItem(db, SITE, eventTypeId, {
      slug: 'yoga', title: 'Yoga', status: 'published',
      eventStartAt: '2027-01-05T09:00:00.000Z', eventEndAt: '2027-01-05T10:00:00.000Z',
      eventLocation: 'The Hall', eventRsvpEnabled: true, eventRsvpCapacity: 12,
      eventPrice: 8, eventCurrency: 'GBP', eventRecurrence: { freq: 'weekly', interval: 1 },
      eventStatus: 'cancelled',
    })
    const copy = await duplicateContentHandler(editorEvent({ method: 'POST', params: { id: origId } })) as { id: string }
    const [row] = await db.select().from(contentItems).where(eq(contentItems.id, copy.id))
    expect(row).toMatchObject({
      status: 'draft',
      eventStartAt: '2027-01-05T09:00:00.000Z', eventEndAt: '2027-01-05T10:00:00.000Z',
      eventLocation: 'The Hall', eventRsvpEnabled: true, eventRsvpCapacity: 12,
      eventPrice: 8, eventCurrency: 'GBP', eventRecurrence: { freq: 'weekly', interval: 1 },
      eventStatus: null,
    })
  })

  it("keeps a product's options and variants under new ids, without download files", async () => {
    const db = getCurrentTestDb()
    const productTypeId = await seedContentType(db, SITE, { slug: 'product', name: 'Products' })
    const origId = await seedContentItem(db, SITE, productTypeId, { slug: 'mug', title: 'Mug', status: 'published' })
    await db.insert(products).values({ contentItemId: origId, siteId: SITE, optionNames: ['Colour'], images: [] })
    await db.insert(productVariants).values([
      { id: 'var-red', siteId: SITE, contentItemId: origId, sku: 'MUG-R', options: ['Red'], priceMinor: 1200, stock: 5, sortOrder: 0 },
      { id: 'var-pdf', siteId: SITE, contentItemId: origId, options: ['Guide'], priceMinor: 300, kind: 'digital', fileKey: `_private/${SITE}/shop/var-pdf/guide.pdf`, fileName: 'guide.pdf', fileSize: 10, sortOrder: 1 },
    ])

    const copy = await duplicateContentHandler(editorEvent({ method: 'POST', params: { id: origId } })) as { id: string }
    const [copiedProduct] = await db.select().from(products).where(eq(products.contentItemId, copy.id))
    expect(copiedProduct?.optionNames).toEqual(['Colour'])
    const variants = await db.select().from(productVariants).where(eq(productVariants.contentItemId, copy.id)).orderBy(productVariants.sortOrder)
    expect(variants.map(v => [v.sku, v.options, v.priceMinor, v.stock])).toEqual([['MUG-R', ['Red'], 1200, 5], [null, ['Guide'], 300, null]])
    expect(variants.some(v => v.id === 'var-red' || v.id === 'var-pdf')).toBe(false)
    expect(variants[1]).toMatchObject({ kind: 'digital', fileKey: null, fileName: null })
  })

  it("makes a copy of a translation a page of its own in the site's language", async () => {
    const db = getCurrentTestDb()
    const origId = await seedContentItem(db, SITE, pageTypeId, { slug: 'about', title: 'About', locale: 'en' })
    const esId = await seedContentItem(db, SITE, pageTypeId, { slug: 'about-es', title: 'Sobre', locale: 'es', sourceItemId: origId })
    const copy = await duplicateContentHandler(editorEvent({ method: 'POST', params: { id: esId } })) as { id: string }
    const [row] = await db.select().from(contentItems).where(eq(contentItems.id, copy.id))
    expect(row?.sourceItemId).toBeNull()
    expect(row?.locale).toBe('en')
  })
})

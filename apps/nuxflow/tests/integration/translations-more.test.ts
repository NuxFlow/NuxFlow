/**
 * Translations, the rest (audit 2026-11-22, theme C): a menu for each language with the
 * site's menu linking to translations otherwise, translating by hand (no AI), and linking
 * an existing page as a translation.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { auditLogs, contentItems, menus } from '@nuxflow/db/schema'
import { ulid } from 'ulid'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))
vi.mock('../../server/utils/rate-limit', () => ({ rateLimit: vi.fn().mockResolvedValue(undefined) }))
vi.mock('../../server/utils/edge-cache', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  withEdgeCache: (_event: unknown, _maxAge: number, fn: () => Promise<unknown>) => fn(),
}))
// No AI anywhere in these: translating by hand must never ask for a model.
const mockModel = vi.fn()
vi.mock('../../server/utils/ai-sdk', async importOriginal => ({
  ...(await importOriginal<Record<string, unknown>>()),
  requireAiSdkModel: (...args: unknown[]) => mockModel(...args),
}))

const { default: publicMenu } = await import('../../server/api/public/menus/[location].get')
const { default: translateHandler } = await import('../../server/api/v1/ai/translate.post')
const { default: patchHandler } = await import('../../server/api/v1/content/[id].patch')

const SITE = 'site-translations-more'
let editorId: string
let pageType: string
let aboutId: string
let aboutEsId: string
type Handler = (e: H3Event) => Promise<unknown>

function ev(opts: { body?: unknown; params?: Record<string, string>; query?: Record<string, string>; method?: string } = {}) {
  return createMockEvent({
    siteId: SITE,
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    session: { user: { id: editorId, name: 'Ed', email: 'ed@tm.test' } },
    body: opts.body,
    params: opts.params,
    query: opts.query,
  }) as unknown as H3Event
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'translations-more.localhost', locale: 'en' })
  editorId = await seedUser(db, { email: 'ed@tm.test', name: 'Ed' })
  await seedRole(db, editorId, SITE, 'editor')
  pageType = await seedContentType(db, SITE, { slug: 'page', name: 'Pages', singularName: 'Page' })
  aboutId = await seedContentItem(db, SITE, pageType, { slug: 'about', title: 'About', status: 'published', visibility: 'public', locale: 'en', excerpt: 'Who we are', seoDescription: 'All about the bakery' })
  aboutEsId = await seedContentItem(db, SITE, pageType, { slug: 'about-es', title: 'Sobre', status: 'published', visibility: 'public', locale: 'es', sourceItemId: aboutId })
  const item = (contentId: string) => ({ id: ulid(), label: 'About', type: 'page', contentId, slug: 'about', target: '_self', children: [] })
  await db.insert(menus).values({ id: ulid(), siteId: SITE, name: 'Main', location: 'header', items: [item(aboutId)] })
})
afterAll(teardownTestDb)

describe('menus per language', () => {
  it('links a page to its translation on a page in that language', async () => {
    const en = await (publicMenu as Handler)(createMockEvent({ siteId: SITE, params: { location: 'header' } }) as unknown as H3Event) as { items: { path?: string }[] }
    expect(en.items[0]!.path).toBe('/about')
    const es = await (publicMenu as Handler)(createMockEvent({ siteId: SITE, params: { location: 'header' }, query: { locale: 'es' } }) as unknown as H3Event) as { items: { path?: string }[] }
    expect(es.items[0]!.path).toBe('/es/about')
  })

  it('uses a language’s own menu when it has one', async () => {
    const db = getCurrentTestDb()
    await db.insert(menus).values({ id: ulid(), siteId: SITE, name: 'Principal', location: 'header', locale: 'es', items: [] })
    const es = await (publicMenu as Handler)(createMockEvent({ siteId: SITE, params: { location: 'header' }, query: { locale: 'es' } }) as unknown as H3Event) as { name: string }
    expect(es.name).toBe('Principal')
    const fr = await (publicMenu as Handler)(createMockEvent({ siteId: SITE, params: { location: 'header' }, query: { locale: 'fr' } }) as unknown as H3Event) as { name: string }
    expect(fr.name).toBe('Main')
  })
})

describe('translating by hand', () => {
  it('makes a linked draft copy with no AI, and opens an unpublished one rather than overwriting it', async () => {
    const db = getCurrentTestDb()
    mockModel.mockClear()
    const first = await (translateHandler as Handler)(ev({ body: { contentItemId: aboutId, targetLocale: 'fr', manual: true } })) as { id: string; updated: boolean }
    expect(mockModel).not.toHaveBeenCalled()
    const draft = await db.query.contentItems.findFirst({ where: and(eq(contentItems.id, first.id), eq(contentItems.siteId, SITE)) })
    // The original's words to translate over, excerpt and search description included.
    expect(draft).toMatchObject({ locale: 'fr', sourceItemId: aboutId, status: 'draft', title: 'About', slug: 'about-fr', excerpt: 'Who we are', seoDescription: 'All about the bakery' })
    const audit = await db.query.auditLogs.findFirst({ where: and(eq(auditLogs.resourceId, first.id), eq(auditLogs.siteId, SITE)) })
    expect(audit?.action).toBe('create')

    const again = await (translateHandler as Handler)(ev({ body: { contentItemId: aboutId, targetLocale: 'fr', manual: true } })) as { id: string }
    expect(again.id).toBe(first.id)
  })

  it('refuses a slug suffix that isn’t letters, numbers and dashes', async () => {
    await expect((translateHandler as Handler)(ev({ body: { contentItemId: aboutId, targetLocale: 'de', manual: true, targetSlugSuffix: '/../x' } })))
      .rejects.toMatchObject({ statusCode: 422 })
  })
})

describe('linking an existing page as a translation', () => {
  it('links a page in another language to its original', async () => {
    const db = getCurrentTestDb()
    const team = await seedContentItem(db, SITE, pageType, { slug: 'equipo', title: 'Equipo', status: 'draft', locale: 'es' })
    const original = await seedContentItem(db, SITE, pageType, { slug: 'team', title: 'Team', status: 'draft', locale: 'en' })
    await (patchHandler as Handler)(ev({ method: 'PATCH', params: { id: team }, body: { sourceItemId: original, locale: 'es' } }))
    const row = await db.query.contentItems.findFirst({ where: and(eq(contentItems.id, team), eq(contentItems.siteId, SITE)) })
    expect(row?.sourceItemId).toBe(original)
  })

  it('refuses a translation of a translation, the same language, and a page that has translations of its own', async () => {
    const db = getCurrentTestDb()
    const other = await seedContentItem(db, SITE, pageType, { slug: 'contacto', title: 'Contacto', status: 'draft', locale: 'es' })
    await expect((patchHandler as Handler)(ev({ method: 'PATCH', params: { id: other }, body: { sourceItemId: aboutEsId, locale: 'es' } })))
      .rejects.toMatchObject({ statusCode: 422 })
    const sameLang = await seedContentItem(db, SITE, pageType, { slug: 'about-2', title: 'About 2', status: 'draft', locale: 'en' })
    await expect((patchHandler as Handler)(ev({ method: 'PATCH', params: { id: sameLang }, body: { sourceItemId: aboutId, locale: 'en' } })))
      .rejects.toMatchObject({ statusCode: 422 })
    const otherOriginal = await seedContentItem(db, SITE, pageType, { slug: 'home-x', title: 'Home', status: 'draft', locale: 'en' })
    await expect((patchHandler as Handler)(ev({ method: 'PATCH', params: { id: aboutId }, body: { sourceItemId: otherOriginal, locale: 'de' } })))
      .rejects.toMatchObject({ statusCode: 422 })
  })
})

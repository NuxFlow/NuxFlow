/**
 * Internal-link ideas in the editor's SEO panel (SEO audit C8): pages about this page's
 * topic it could link to, and pages mentioning the topic that could link here — leaving
 * out the page itself, its translations, other languages and links that already exist.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedContentItem, seedContentType, seedRole, seedSite, seedUser } from '../helpers/seed'
import { reindexContentItems } from '../../server/utils/search'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { default: handler } = await import('../../server/routes/_nuxflow/link-ideas.get')
const { topicWords, snippetPieces } = await import('../../server/utils/link-ideas')

const SITE = 'site-link-ideas'
const db = () => getCurrentTestDb()
const doc = (text: string, href?: string) => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text, ...(href ? { marks: [{ type: 'link', attrs: { href } }] } : {}) }] }],
})

let authorId: string
const ids: Record<string, string> = {}

function ev(query: Record<string, string>, userId = authorId) {
  return createMockEvent({ siteId: SITE, query, session: { user: { id: userId, name: 'A', email: 'a@links.test' } } }) as unknown as H3Event
}
type Result = { topic: string; linkTo: { id: string; path: string; snippet: { text: string; mark: boolean }[] }[]; linkFrom: { id: string; path: string }[] }

beforeAll(async () => {
  await initTestDb()
  await seedSite(db(), { id: SITE, domain: 'links.localhost' })
  authorId = await seedUser(db(), { email: 'a@links.test' })
  await seedRole(db(), authorId, SITE, 'author')
  const typeId = await seedContentType(db(), SITE)
  const add = async (key: string, over: Record<string, unknown>) => {
    ids[key] = await seedContentItem(db(), SITE, typeId, over as never)
  }
  await add('main', { title: 'Sourdough starter guide', slug: 'sourdough-starter', focusKeyword: 'sourdough starter', content: doc('How to keep a starter alive.', '/already-linked') })
  await add('mentions', { title: 'Weekend baking', slug: 'weekend-baking', content: doc('Feed your sourdough starter on Friday night before baking.') })
  await add('linksHere', { title: 'Bread basics', slug: 'bread-basics', content: doc('Read about the sourdough starter first.', '/sourdough-starter') })
  await add('related', { title: 'Sourdough loaf recipe', slug: 'sourdough-loaf', content: doc('A simple loaf.') })
  await add('alreadyLinked', { title: 'Sourdough tools', slug: 'already-linked', content: doc('Tins and baskets for sourdough.') })
  await add('french', { title: 'Levain', slug: 'levain', locale: 'fr', content: doc('Le sourdough starter en français.') })
  await add('translation', { title: 'Guide du levain', slug: 'sourdough-starter-fr', locale: 'en', sourceItemId: undefined, content: doc('sourdough starter') })
  await add('draft', { title: 'Sourdough secrets', slug: 'secrets', status: 'draft', content: doc('sourdough starter secrets') })
  // The translation's own row is in English here only so the language filter doesn't hide it.
  const { contentItems } = await import('@nuxflow/db/schema')
  const { eq } = await import('drizzle-orm')
  await db().update(contentItems).set({ sourceItemId: ids.main }).where(eq(contentItems.id, ids.translation!))
  await reindexContentItems(db(), SITE, Object.values(ids))
})
afterAll(teardownTestDb)

describe('topic words and snippets', () => {
  it('drops short and common words', () => {
    expect(topicWords('How to bake THE best Sourdough bread')).toEqual(['bake', 'best', 'sourdough', 'bread'])
  })
  it('splits marked snippets into plain text pieces', () => {
    expect(snippetPieces('feed your \u0001sourdough\u0002 on Friday')).toEqual([
      { text: 'feed your ', mark: false }, { text: 'sourdough', mark: true }, { text: ' on Friday', mark: false },
    ])
  })
})

describe('GET /_nuxflow/link-ideas', () => {
  it('suggests related pages to link to and pages that could link here', async () => {
    const res = await (handler as (e: H3Event) => Promise<Result>)(ev({ item: ids.main! }))
    expect(res.topic).toBe('sourdough starter')
    const to = res.linkTo.map(r => r.id)
    expect(to).toEqual(expect.arrayContaining([ids.related, ids.mentions]))
    for (const left of [ids.main, ids.alreadyLinked, ids.french, ids.translation, ids.draft]) expect(to).not.toContain(left)
    const from = res.linkFrom.map(r => r.id)
    expect(from).toContain(ids.mentions)
    for (const left of [ids.linksHere, ids.main, ids.french, ids.translation, ids.draft]) expect(from).not.toContain(left)
    expect(res.linkFrom.find(r => r.id === ids.mentions)!.path).toBe('/weekend-baking')
  })

  it('uses the keyword as typed when one is given', async () => {
    const res = await (handler as (e: H3Event) => Promise<Result>)(ev({ item: ids.main!, topic: 'loaf recipe' }))
    expect(res.linkTo.map(r => r.id)).toEqual([ids.related])
    expect(res.linkTo[0]!.snippet.some(p => p.mark)).toBe(true)
  })

  it('is refused to someone without a role on the site, and 404s another site\'s page', async () => {
    const stranger = await seedUser(db(), { email: 's@links.test' })
    await expect((handler as (e: H3Event) => Promise<Result>)(ev({ item: ids.main! }, stranger))).rejects.toMatchObject({ statusCode: 403 })
    await expect((handler as (e: H3Event) => Promise<Result>)(ev({ item: 'nope' }))).rejects.toMatchObject({ statusCode: 404 })
  })
})

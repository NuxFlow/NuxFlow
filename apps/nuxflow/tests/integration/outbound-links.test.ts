/**
 * Links to other websites (SEO audit C9): the audit records them, the hourly task checks
 * them a few per website, and a link is reported only after two failed checks in a row.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { outboundLinks } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { seedSite } from '../helpers/seed'
import type { safeFetch as SafeFetch } from '../../server/utils/ssrf'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { registerOutboundLinks, checkDueOutboundLinks, checkOutboundLink } = await import('../../server/utils/outbound-links')

const SITE = 'site-outbound-01'
const db = () => getCurrentTestDb()

/** A fake web: status by URL, or 'down' for no answer. */
function fakeFetch(web: Record<string, number | 'down'>, log: string[] = []) {
  return (async (url: string, init?: RequestInit) => {
    log.push(`${init?.method ?? 'GET'} ${url}`)
    const s = web[url]
    if (s === undefined || s === 'down') throw new TypeError('fetch failed')
    return new Response(null, { status: s })
  }) as unknown as typeof SafeFetch
}

beforeAll(async () => {
  await initTestDb()
  await seedSite(db(), { id: SITE, domain: 'outbound.test' })
})
afterAll(teardownTestDb)

describe('checking one link', () => {
  it('falls back to GET when HEAD is refused, and treats bot walls as working', async () => {
    const log: string[] = []
    const web = { 'https://a.example/': 405 }
    const headRefused = fakeFetch(web, log)
    // HEAD answers 405; the GET retry answers 200.
    let calls = 0
    const fetcher = (async (url: string, init?: RequestInit) => {
      calls++
      return calls === 1 ? headRefused(url, init) : new Response(null, { status: 200 })
    }) as typeof headRefused
    expect(await checkOutboundLink('https://a.example/', fetcher)).toEqual({ statusCode: 200, error: null, ok: true })
    expect(await checkOutboundLink('https://b.example/', fakeFetch({ 'https://b.example/': 403 }))).toMatchObject({ ok: true })
    expect(await checkOutboundLink('https://c.example/', fakeFetch({ 'https://c.example/': 404 }))).toMatchObject({ statusCode: 404, ok: false })
    expect(await checkOutboundLink('https://d.example/', fakeFetch({}))).toEqual({ statusCode: null, error: 'could not connect', ok: false })
  })
})

describe('the audit and the background check together', () => {
  it('records new links, skips the site\'s own and private addresses, and reports a link after two failures', async () => {
    const found = ['https://ok.example/', 'https://gone.example/', 'https://outbound.test/self', 'http://127.0.0.1/x']
    const first = await registerOutboundLinks(db(), SITE, found, { complete: true, ownHosts: ['outbound.test'] })
    expect([...first.keys()].sort()).toEqual(['https://gone.example/', 'https://ok.example/'])
    expect([...first.values()].every(s => !s.checked && !s.broken)).toBe(true)

    const web = { 'https://ok.example/': 200, 'https://gone.example/': 404 } as const
    expect(await checkDueOutboundLinks(db(), fakeFetch(web))).toEqual({ checked: 2, ok: 1, failed: 1 })
    // Nothing is due straight after.
    expect(await checkDueOutboundLinks(db(), fakeFetch(web))).toMatchObject({ checked: 0 })

    let states = await registerOutboundLinks(db(), SITE, found, { complete: true, ownHosts: ['outbound.test'] })
    expect(states.get('https://gone.example/')).toEqual({ checked: true, broken: null })

    // A day later the failing link is checked again and now counts as broken.
    await db().update(outboundLinks).set({ checkedAt: new Date(Date.now() - 25 * 3600_000).toISOString() }).where(eq(outboundLinks.url, 'https://gone.example/'))
    expect(await checkDueOutboundLinks(db(), fakeFetch(web))).toMatchObject({ checked: 1, failed: 1 })
    states = await registerOutboundLinks(db(), SITE, found, { complete: true, ownHosts: ['outbound.test'] })
    expect(states.get('https://gone.example/')).toEqual({ checked: true, broken: 'page not found' })
    expect(states.get('https://ok.example/')).toEqual({ checked: true, broken: null })
  })

  it('forgets links no page has any more, but only when the audit read every page', async () => {
    await registerOutboundLinks(db(), SITE, ['https://ok.example/'], { complete: false, ownHosts: [] })
    expect(await db().select().from(outboundLinks).where(eq(outboundLinks.siteId, SITE))).toHaveLength(2)
    await registerOutboundLinks(db(), SITE, ['https://ok.example/'], { complete: true, ownHosts: [] })
    expect((await db().select().from(outboundLinks).where(eq(outboundLinks.siteId, SITE))).map(r => r.url)).toEqual(['https://ok.example/'])
  })

  it('checks at most three links on one website per run', async () => {
    const urls = Array.from({ length: 6 }, (_, i) => `https://busy.example/p${i}`)
    await registerOutboundLinks(db(), SITE, ['https://ok.example/', ...urls], { complete: true, ownHosts: [] })
    const log: string[] = []
    const result = await checkDueOutboundLinks(db(), fakeFetch(Object.fromEntries(urls.map(u => [u, 200])), log))
    expect(result.checked).toBe(3)
    expect(log.filter(l => l.includes('busy.example'))).toHaveLength(3)
  })
})

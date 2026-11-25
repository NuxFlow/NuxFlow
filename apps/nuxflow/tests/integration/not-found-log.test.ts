import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedRole, seedSite, seedUser } from '../helpers/seed'
import { recordNotFoundHit } from '../../server/utils/not-found-log'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { default: listRedirects } = await import('../../server/api/v1/redirects/index.get')
const { default: postRedirects } = await import('../../server/api/v1/redirects/index.post')

type Handler = (e: H3Event) => Promise<unknown>
const SITE = 'site-404-log-01'
let editorId: string

function ev(body?: unknown) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: editorId, name: 'Editor', email: 'ed@404.test' } },
    body,
    method: body !== undefined ? 'POST' : 'GET',
  }) as unknown as H3Event
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: '404.localhost' })
  editorId = await seedUser(db, { email: 'ed@404.test' })
  await seedRole(db, editorId, SITE, 'editor')
})

afterAll(teardownTestDb)

describe('404 log and redirect resolution', () => {
  it('records 404 hits, clears them when redirected, and supports dismiss/clear', async () => {
    const db = getCurrentTestDb()
    await recordNotFoundHit(db, SITE, '/old-pricing', 'https://google.com')
    await recordNotFoundHit(db, SITE, '/old-pricing/', null)
    await recordNotFoundHit(db, SITE, '/broken-link', null)
    await recordNotFoundHit(db, SITE, '/wp-login.php', null) // ignored

    const list1 = await (listRedirects as Handler)(ev()) as { notFound: { path: string; hits: number; lastReferer: string | null }[] }
    expect(list1.notFound).toHaveLength(2)
    expect(list1.notFound[0]).toMatchObject({ path: '/old-pricing', hits: 2, lastReferer: 'https://google.com' })

    // Creating a redirect for /old-pricing automatically removes it from the 404 log.
    await (postRedirects as Handler)(ev({ from: '/old-pricing', to: '/pricing', statusCode: 301 }))
    const list2 = await (listRedirects as Handler)(ev()) as { notFound: { path: string }[] }
    expect(list2.notFound.map(n => n.path)).toEqual(['/broken-link'])

    // Dismissing removes the remaining entry.
    await (postRedirects as Handler)(ev({ action: 'dismiss-404', path: '/broken-link' }))
    const list3 = await (listRedirects as Handler)(ev()) as { notFound: unknown[] }
    expect(list3.notFound).toEqual([])

    // Clear removes multiple entries at once.
    await recordNotFoundHit(db, SITE, '/a', null)
    await recordNotFoundHit(db, SITE, '/b', null)
    await (postRedirects as Handler)(ev({ action: 'clear-404' }))
    const list4 = await (listRedirects as Handler)(ev()) as { notFound: unknown[] }
    expect(list4.notFound).toEqual([])
  })
})

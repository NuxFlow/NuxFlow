/**
 * "Someone else is editing this" (content-editor audit F4): the editor's heartbeat route
 * (/_nuxflow/editing, server/utils/content-presence.ts) and its nightly cleanup.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { contentPresence } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { default: editing } = await import('../../server/routes/_nuxflow/editing.post')
const { PRESENCE_FRESH_MS } = await import('../../shared/lib/content-presence')

const SITE = 'site-presence-01'
const OTHER_SITE = 'site-presence-02'
let samId: string
let aliId: string
let viewerId: string
let itemId: string
let foreignItemId: string
type Handler = (e: H3Event) => Promise<{ others: Array<{ userId: string; name: string }> }>

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'presence.localhost' })
  await seedSite(db, { id: OTHER_SITE, domain: 'presence-2.localhost' })
  samId = await seedUser(db, { email: 'sam@presence.test', name: 'Sam Editor' })
  aliId = await seedUser(db, { email: 'ali@presence.test', name: 'Ali Author' })
  viewerId = await seedUser(db, { email: 'val@presence.test', name: 'Val Viewer' })
  await seedRole(db, samId, SITE, 'editor')
  await seedRole(db, aliId, SITE, 'author')
  await seedRole(db, viewerId, SITE, 'viewer')
  const typeId = await seedContentType(db, SITE, { slug: 'page', name: 'Pages', singularName: 'Page' })
  itemId = await seedContentItem(db, SITE, typeId, { slug: 'shared', title: 'Shared' })
  const otherType = await seedContentType(db, OTHER_SITE, { slug: 'page', name: 'Pages', singularName: 'Page' })
  foreignItemId = await seedContentItem(db, OTHER_SITE, otherType, { slug: 'theirs', title: 'Theirs' })
})
afterAll(teardownTestDb)

const call = (userId: string, body: unknown, headers: Record<string, string> = {}) =>
  (editing as unknown as Handler)(createMockEvent({
    siteId: SITE, method: 'POST', body, headers: { 'sec-fetch-site': 'same-origin', ...headers },
    session: { user: { id: userId, name: 'X', email: `${userId}@presence.test` } },
  }) as unknown as H3Event)

describe('/_nuxflow/editing', () => {
  it('tells each person who else has the item open, and forgets someone who leaves', async () => {
    expect((await call(samId, { action: 'here', item: itemId })).others).toEqual([])
    expect((await call(aliId, { action: 'here', item: itemId })).others).toEqual([{ userId: samId, name: 'Sam Editor' }])
    expect((await call(samId, { action: 'here', item: itemId })).others).toEqual([{ userId: aliId, name: 'Ali Author' }])
    await call(aliId, { action: 'leave', item: itemId })
    expect((await call(samId, { action: 'here', item: itemId })).others).toEqual([])
  })

  it('leaves out someone whose last beat is too old', async () => {
    await call(aliId, { action: 'here', item: itemId })
    const stale = new Date(Date.now() - PRESENCE_FRESH_MS - 5_000).toISOString()
    await getCurrentTestDb().update(contentPresence).set({ seenAt: stale }).where(eq(contentPresence.userId, aliId))
    expect((await call(samId, { action: 'here', item: itemId })).others).toEqual([])
  })

  it('refuses viewers, another site’s item and cross-site requests', async () => {
    await expect(call(viewerId, { action: 'here', item: itemId })).rejects.toMatchObject({ statusCode: 403 })
    await expect(call(samId, { action: 'here', item: foreignItemId })).rejects.toMatchObject({ statusCode: 404 })
    await expect(call(samId, { action: 'here', item: itemId }, { 'sec-fetch-site': 'cross-site', cookie: 'better-auth.session_token=x' })).rejects.toMatchObject({ statusCode: 403 })
  })
})

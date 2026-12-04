/**
 * "Take down on" (content-editor audit F6): unpublishAt on content, checked by the shared
 * date rules, and archived by the every-minute publish-scheduled task once it has passed.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { contentItems } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))
vi.mock('../../server/utils/system-event', () => ({
  createSystemEvent: (opts: { env: unknown; siteId?: string }) => {
    const event = createMockEvent({ siteId: opts.siteId }) as unknown as { context: Record<string, unknown> }
    event.context.cloudflare = { env: opts.env, context: { waitUntil: (p: Promise<unknown>) => { void p } } }
    return event
  },
}))
const afterWrite = vi.fn().mockResolvedValue(undefined)
vi.mock('../../server/utils/content-after-write', () => ({
  afterContentWrite: (...args: unknown[]) => afterWrite(...args),
}))

const { default: patchHandler } = await import('../../server/api/v1/content/[id].patch')
const { publishScheduled } = await import('../../server/scheduled/publish-scheduled')
const { buildBackup } = await import('../../server/utils/backup')

const SITE = 'site-unpublish-01'
let editorId: string
let authorId: string
let typeId: string
type Handler = (e: H3Event) => Promise<unknown>

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'unpublish.localhost' })
  editorId = await seedUser(db, { email: 'editor@unpublish.test', name: 'Sam Editor' })
  authorId = await seedUser(db, { email: 'author@unpublish.test', name: 'Ali Author' })
  await seedRole(db, editorId, SITE, 'editor')
  await seedRole(db, authorId, SITE, 'author')
  typeId = await seedContentType(db, SITE, { slug: 'post', name: 'Posts', singularName: 'Post' })
})
afterAll(teardownTestDb)

const patch = (id: string, userId: string, body: Record<string, unknown>) =>
  (patchHandler as Handler)(createMockEvent({ siteId: SITE, params: { id }, body, session: { user: { id: userId, name: 'X', email: `${userId}@unpublish.test` } } }) as unknown as H3Event)
const row = (id: string) => getCurrentTestDb().query.contentItems.findFirst({ where: eq(contentItems.id, id) })
const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString()
const post = (slug: string, extra: Record<string, unknown> = {}) =>
  seedContentItem(getCurrentTestDb(), SITE, typeId, { authorId, slug, title: slug, status: 'published', visibility: 'public', ...extra })

describe('setting a take-down date', () => {
  it('an editor sets a future date; a past one, or one before publishing, is refused', async () => {
    const id = await post('offer')
    await patch(id, editorId, { unpublishAt: inHours(48) })
    expect(new Date((await row(id))!.unpublishAt!).getTime()).toBeGreaterThan(Date.now() + 47 * 3_600_000)
    await expect(patch(id, editorId, { unpublishAt: inHours(-1) })).rejects.toMatchObject({ statusCode: 422 })

    const later = await post('later', { status: 'scheduled', scheduledAt: inHours(24) })
    await expect(patch(later, editorId, { unpublishAt: inHours(12) })).rejects.toMatchObject({ statusCode: 422 })
    await patch(later, editorId, { unpublishAt: inHours(36) })
    expect((await row(later))?.unpublishAt).not.toBeNull()

    // Clearing it is always allowed.
    await patch(id, editorId, { unpublishAt: null })
    expect((await row(id))?.unpublishAt).toBeNull()
  })

  it('refuses one on the homepage, and from an author', async () => {
    const home = await post('home')
    await expect(patch(home, editorId, { unpublishAt: inHours(5) })).rejects.toMatchObject({ statusCode: 422 })
    const own = await post('author-own', { status: 'draft' })
    await expect(patch(own, authorId, { unpublishAt: inHours(5) })).rejects.toMatchObject({ statusCode: 403 })
    // An author's editor sends back the date an editor set, unchanged: that's fine.
    const set = inHours(9)
    await patch(own, editorId, { unpublishAt: set })
    await patch(own, authorId, { title: 'Edited by the author', unpublishAt: set.replace('.000Z', 'Z') })
    expect((await row(own))?.title).toBe('Edited by the author')
  })
})

describe('the publish-scheduled task', () => {
  it('archives a published item once its date has passed, and leaves the rest alone', async () => {
    const due = await post('due-down', { unpublishAt: inHours(-0.1) })
    const later = await post('not-yet', { unpublishAt: inHours(3) })
    const draft = await post('draft-with-date', { status: 'draft', unpublishAt: inHours(-1) })
    // The homepage (made in the test above) with a date written straight to the table: the
    // task skips it anyway.
    const home = (await getCurrentTestDb().query.contentItems.findFirst({ where: eq(contentItems.slug, 'home') }))!.id
    await getCurrentTestDb().update(contentItems).set({ unpublishAt: inHours(-1) }).where(eq(contentItems.id, home))
    const before = await row(due)

    const result = await publishScheduled()
    expect(result.unpublished).toBeGreaterThanOrEqual(1)

    expect(await row(due)).toMatchObject({ status: 'archived', unpublishAt: null, version: before!.version + 1 })
    expect((await row(later))?.status).toBe('published')
    expect((await row(draft))?.status).toBe('draft')
    expect((await row(home))?.status).toBe('published')

    // Nothing left to do on the next run.
    expect((await publishScheduled()).unpublished).toBe(0)
  })
})

describe('backup', () => {
  it('carries the take-down date', async () => {
    const id = await post('backed-up', { unpublishAt: inHours(72) })
    const backup = await buildBackup(createMockEvent({ siteId: SITE, session: { user: { id: editorId, name: 'X', email: 'x@unpublish.test' } } }) as unknown as H3Event, SITE)
    const stored = (await row(id))!.unpublishAt
    expect(backup.content.find(c => c.slug === 'backed-up')?.unpublishAt).toBe(stored)
  })
})

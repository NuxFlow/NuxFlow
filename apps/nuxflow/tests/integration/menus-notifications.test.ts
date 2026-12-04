/**
 * Integration tests for menu read/update/delete behaviour (the role floor itself is
 * covered by menus-permissions.test.ts), in-app notifications, and the
 * sendNotification() helper that feeds them.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { H3Event } from 'h3'
import type { TemplatedEmail } from '../../server/utils/email-template'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem } from '../helpers/seed'
import { menus, notifications } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import type * as CfEnv from '../../server/utils/cf-env'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { mockPurgeEdge, mockPurgeAllPages, mockSendEmail, mockSendPush } = vi.hoisted(() => ({
  mockPurgeEdge: vi.fn().mockResolvedValue(undefined),
  mockPurgeAllPages: vi.fn().mockResolvedValue(undefined),
  mockSendEmail: vi.fn().mockResolvedValue(undefined),
  mockSendPush: vi.fn().mockResolvedValue(undefined),
}))
vi.mock('../../server/utils/edge-cache', () => ({
  purgeEdgeCache: mockPurgeEdge,
  purgeAllPublicPages: mockPurgeAllPages,
  withEdgeCache: (_event: unknown, _maxAge: number, fn: () => Promise<unknown>) => fn(),
}))
vi.mock('../../server/utils/cf-env', async importOriginal => ({
  ...(await importOriginal<typeof CfEnv>()),
  waitUntil: (_event: unknown, promise: Promise<unknown>) => { void promise },
}))
vi.mock('../../server/utils/email-template', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  sendTemplatedEmail: mockSendEmail,
}))
vi.mock('../../server/utils/webpush', () => ({ sendPushToUser: mockSendPush }))

const { renderEmailTemplate } = await import('../../server/utils/email-template')
const { default: listMenusHandler } = await import('../../server/api/v1/menus/index.get')
const { default: getMenuHandler } = await import('../../server/api/v1/menus/[id].get')
const { default: createMenuHandler } = await import('../../server/api/v1/menus/index.post')
const { default: patchMenuHandler } = await import('../../server/api/v1/menus/[id].patch')
const { default: deleteMenuHandler } = await import('../../server/api/v1/menus/[id].delete')
const { default: publicMenuHandler } = await import('../../server/api/public/menus/[location].get')
const { default: listNotificationsHandler } = await import('../../server/api/v1/notifications/index.get')
const { default: readNotificationHandler } = await import('../../server/api/v1/notifications/[id]/read.post')
const { sendNotification } = await import('../../server/utils/notify')

type Handler = (e: H3Event) => Promise<unknown>

const SITE = 'site-menus-notif-01'
const OTHER = 'site-menus-notif-02'
let editorId: string
let viewerId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'mn.localhost' })
  await seedSite(db, { id: OTHER, domain: 'mn2.localhost' })
  editorId = await seedUser(db, { email: 'editor@mn.test', name: 'Ed' })
  viewerId = await seedUser(db, { email: 'viewer@mn.test' })
  await seedRole(db, editorId, SITE, 'editor')
  await seedRole(db, viewerId, SITE, 'viewer')
  await seedRole(db, editorId, OTHER, 'editor')
})

afterAll(teardownTestDb)
beforeEach(() => {
  mockPurgeEdge.mockClear()
  mockPurgeAllPages.mockClear()
  mockSendEmail.mockClear()
  mockSendPush.mockClear()
})

function ev(userId: string, opts: { siteId?: string; body?: unknown; params?: Record<string, string> } = {}) {
  return createMockEvent({
    siteId: opts.siteId ?? SITE,
    session: { user: { id: userId, name: 'U', email: 'u@example.com' } },
    body: opts.body,
    params: opts.params,
  }) as unknown as H3Event
}

async function seedMenu(siteId: string, overrides: Partial<typeof menus.$inferInsert> = {}) {
  const id = ulid()
  await getCurrentTestDb().insert(menus).values({ id, siteId, name: 'Menu', items: [], ...overrides })
  return id
}

describe('menu reads', () => {
  it('lists only this site\'s menus and 404s on another site\'s id', async () => {
    const mine = await seedMenu(SITE, { name: 'Main', location: 'header' })
    const theirs = await seedMenu(OTHER, { name: 'Foreign' })

    const list = await (listMenusHandler as Handler)(ev(viewerId)) as { menus: { name: string }[] }
    expect(list.menus.map(m => m.name)).toContain('Main')
    expect(list.menus.map(m => m.name)).not.toContain('Foreign')

    expect(await (getMenuHandler as Handler)(ev(viewerId, { params: { id: mine } }))).toMatchObject({ name: 'Main' })
    await expect((getMenuHandler as Handler)(ev(viewerId, { params: { id: theirs } }))).rejects.toMatchObject({ statusCode: 404 })
  })

  it("gives the editor each page link's current address and status; a deleted page is absent", async () => {
    const db = getCurrentTestDb()
    const typeId = await seedContentType(db, SITE, { slug: 'status-page', name: 'Page', singularName: 'Page' })
    const live = await seedContentItem(db, SITE, typeId, { slug: 'contact-us', title: 'Contact', status: 'published', visibility: 'public' })
    const draft = await seedContentItem(db, SITE, typeId, { slug: 'soon', title: 'Soon', status: 'draft', visibility: 'public' })
    const foreign = await seedContentItem(db, OTHER, await seedContentType(db, OTHER, { slug: 'status-page', name: 'Page', singularName: 'Page' }), { slug: 'theirs', title: 'Theirs', status: 'published' })
    const id = await seedMenu(SITE, {
      items: [
        { id: 'a', label: 'Contact', type: 'page', contentId: live, slug: 'contact', target: '_self', children: [
          { id: 'b', label: 'Soon', type: 'page', contentId: draft, slug: 'soon', target: '_self' },
        ] },
        { id: 'c', label: 'Gone', type: 'page', contentId: 'deleted-item', slug: 'gone', target: '_self', children: [] },
        { id: 'd', label: 'Theirs', type: 'page', contentId: foreign, slug: 'theirs', target: '_self', children: [] },
      ],
    })
    const menu = await (getMenuHandler as Handler)(ev(viewerId, { params: { id } })) as { pages: Record<string, { path: string; status: string }> }
    expect(menu.pages[live]).toMatchObject({ path: '/contact-us', status: 'published' })
    expect(menu.pages[draft]).toMatchObject({ status: 'draft' })
    expect(menu.pages['deleted-item']).toBeUndefined()
    // Another site's item is never described.
    expect(menu.pages[foreign]).toBeUndefined()
  })
})

describe('POST /api/v1/menus with copyFrom (duplicate)', () => {
  it('copies the items with new ids and no place, into the chosen language', async () => {
    const source = await seedMenu(SITE, {
      name: 'Main',
      location: 'header',
      items: [
        { id: 'p1', label: 'Services', type: 'heading', target: '_self', children: [
          { id: 'c1', label: 'Design', type: 'url', url: '/design', target: '_self' },
        ] },
        { id: 'p2', label: 'Book', type: 'url', url: '/book', target: '_self', style: 'button', children: [] },
      ],
    })
    const { id } = await (createMenuHandler as Handler)(ev(editorId, { body: { name: 'Main (FR)', locale: 'fr', copyFrom: source } })) as { id: string }
    const [copy] = await getCurrentTestDb().select().from(menus).where(eq(menus.id, id))
    expect(copy).toMatchObject({ name: 'Main (FR)', location: null, locale: 'fr' })
    const items = copy!.items as { id: string; label: string; type: string; style?: string; children: { id: string; label: string }[] }[]
    expect(items.map(i => [i.label, i.type, i.style])).toEqual([['Services', 'heading', undefined], ['Book', 'url', 'button']])
    expect(items[0]!.children.map(c => c.label)).toEqual(['Design'])
    expect([items[0]!.id, items[1]!.id, items[0]!.children[0]!.id]).not.toContain('p1')
    expect(new Set([items[0]!.id, items[1]!.id, items[0]!.children[0]!.id]).size).toBe(3)
    // The original keeps its place and items.
    const [original] = await getCurrentTestDb().select().from(menus).where(eq(menus.id, source))
    expect(original).toMatchObject({ location: 'header' })
    expect((original!.items as { id: string }[])[0]!.id).toBe('p1')
  })

  it("can't copy another site's menu", async () => {
    const theirs = await seedMenu(OTHER, { name: 'Foreign', items: [{ id: 'x', label: 'Secret', type: 'url', url: '/s', target: '_self', children: [] }] })
    await expect((createMenuHandler as Handler)(ev(editorId, { body: { name: 'Stolen', copyFrom: theirs } }))).rejects.toMatchObject({ statusCode: 404 })
    const rows = await getCurrentTestDb().select().from(menus).where(and(eq(menus.siteId, SITE), eq(menus.name, 'Stolen')))
    expect(rows).toHaveLength(0)
  })
})

describe('PATCH /api/v1/menus/:id', () => {
  it('keeps an icon from the list and a nofollow/sponsored choice; refuses any other icon', async () => {
    const id = await seedMenu(SITE)
    await (patchMenuHandler as Handler)(ev(editorId, { params: { id }, body: { items: [
      { id: 'a', label: 'Shop', type: 'url', url: 'https://shop.example', icon: 'shopping-bag', rel: 'sponsored', show: 'members', children: [] },
    ] } }))
    const [row] = await getCurrentTestDb().select().from(menus).where(eq(menus.id, id))
    expect((row!.items as { icon?: string; rel?: string }[])[0]).toMatchObject({ icon: 'shopping-bag', rel: 'sponsored', show: 'members' })
    await expect((patchMenuHandler as Handler)(ev(editorId, { params: { id }, body: { items: [
      { id: 'a', label: 'Shop', type: 'url', url: '/shop', icon: 'not-an-icon', children: [] },
    ] } }))).rejects.toMatchObject({ statusCode: 422 })
  })

  it('updates nested items, applying the default target', async () => {
    const id = await seedMenu(SITE, { location: 'sidebar' })
    await (patchMenuHandler as Handler)(ev(editorId, {
      params: { id },
      body: { items: [{ label: 'Docs', url: '/docs', children: [{ label: 'API', url: '/docs/api' }] }] },
    }))
    const row = await getCurrentTestDb().query.menus.findFirst({ where: eq(menus.id, id) })
    expect(row?.items).toEqual([
      { label: 'Docs', url: '/docs', target: '_self', children: [{ label: 'API', url: '/docs/api', target: '_self' }] },
    ])
    expect(mockPurgeEdge).toHaveBeenCalledWith(expect.anything(), ['/api/public/menus/sidebar', `/api/public/menus/${id}`])
    // The sidebar is rendered into every page too, so cached pages are refreshed.
    expect(mockPurgeAllPages).toHaveBeenCalledWith(expect.anything(), SITE)
  })

  it('purges both old and new locations when a menu moves, plus all pages for header/footer', async () => {
    const id = await seedMenu(SITE, { location: 'sidebar' })
    await (patchMenuHandler as Handler)(ev(editorId, { params: { id }, body: { location: 'footer' } }))
    const paths = mockPurgeEdge.mock.calls[0][1] as string[]
    expect(paths.sort()).toEqual([`/api/public/menus/${id}`, '/api/public/menus/footer', '/api/public/menus/sidebar'].sort())
    expect(mockPurgeAllPages).toHaveBeenCalledWith(expect.anything(), SITE)
  })

  it('clears the location when set to null', async () => {
    const id = await seedMenu(SITE, { location: 'header' })
    await (patchMenuHandler as Handler)(ev(editorId, { params: { id }, body: { location: null } }))
    const row = await getCurrentTestDb().query.menus.findFirst({ where: eq(menus.id, id) })
    expect(row?.location).toBeNull()
  })

  it('rejects an unknown location and a javascript-free but invalid target', async () => {
    const id = await seedMenu(SITE)
    await expect((patchMenuHandler as Handler)(ev(editorId, { params: { id }, body: { location: 'popup' } })))
      .rejects.toMatchObject({ statusCode: 422 })
    await expect((patchMenuHandler as Handler)(ev(editorId, { params: { id }, body: { items: [{ label: 'x', target: '_parent' }] } })))
      .rejects.toMatchObject({ statusCode: 422 })
  })

  it('cannot update another site\'s menu', async () => {
    const theirs = await seedMenu(OTHER, { name: 'Foreign' })
    await expect((patchMenuHandler as Handler)(ev(editorId, { params: { id: theirs }, body: { name: 'Hijacked' } })))
      .rejects.toMatchObject({ statusCode: 404 })
    const row = await getCurrentTestDb().query.menus.findFirst({ where: eq(menus.id, theirs) })
    expect(row?.name).toBe('Foreign')
  })
})

describe('public menus', () => {
  it("serves a menu by id (the Links block), only this site's, and refuses other addresses", async () => {
    const id = await seedMenu(SITE, { name: 'Services', location: null, items: [{ id: 'a', label: 'Design', type: 'url', url: '/design', target: '_self', children: [] }] })
    const theirs = await seedMenu(OTHER, { name: 'Theirs', items: [{ id: 'x', label: 'Secret', type: 'url', url: '/x', target: '_self', children: [] }] })
    const get = (location: string) => (publicMenuHandler as Handler)(createMockEvent({ siteId: SITE, params: { location } }) as unknown as H3Event)
    expect(await get(id)).toMatchObject({ id, items: [{ label: 'Design', url: '/design' }] })
    expect(await get(theirs)).toBeNull()
    await expect(get('not-a-place')).rejects.toMatchObject({ statusCode: 404 })
  })

  it('links pages by their current address, the homepage at /, and drops unpublished pages', async () => {
    const db = getCurrentTestDb()
    const typeId = await seedContentType(db, SITE, { slug: 'menu-page', name: 'Page', singularName: 'Page' })
    const home = await seedContentItem(db, SITE, typeId, { slug: 'home', title: 'Home', status: 'published', visibility: 'public' })
    const renamed = await seedContentItem(db, SITE, typeId, { slug: 'about-us', title: 'About', status: 'published', visibility: 'public' })
    const draft = await seedContentItem(db, SITE, typeId, { slug: 'secret', title: 'Secret', status: 'draft', visibility: 'public' })
    await seedMenu(SITE, {
      location: 'footer',
      // Newer than any footer menu an earlier test left behind.
      updatedAt: '2999-01-01 00:00:00',
      items: [
        { id: 'a', label: 'Home', type: 'page', contentId: home, slug: 'home', target: '_self', children: [] },
        // Stored with its old slug: the link follows the page's rename.
        { id: 'b', label: 'About', type: 'page', contentId: renamed, slug: 'about', target: '_self', children: [] },
        { id: 'c', label: 'Secret', type: 'page', contentId: draft, slug: 'secret', target: '_self', children: [] },
        { id: 'd', label: 'Docs', type: 'url', url: 'https://example.com', target: '_blank', children: [] },
      ],
    })
    const menu = await (publicMenuHandler as Handler)(createMockEvent({ siteId: SITE, params: { location: 'footer' } }) as unknown as H3Event) as { items: { label: string; path?: string }[] }
    expect(menu.items.map(i => [i.label, i.path])).toEqual([['Home', '/'], ['About', '/about-us'], ['Docs', undefined]])
  })

  it('shows a heading only while it has links under it, and saves top-level headings and buttons only', async () => {
    await seedMenu(SITE, {
      location: 'footer',
      updatedAt: '2999-12-31 00:00:00',
      items: [
        { id: 'h1', label: 'Services', type: 'heading', target: '_self', children: [{ id: 'k', label: 'Docs', type: 'url', url: '/docs', target: '_self' }] },
        { id: 'h2', label: 'Empty', type: 'heading', target: '_self', children: [] },
        { id: 'b', label: 'Book', type: 'url', url: '/book', target: '_self', style: 'button', children: [] },
      ],
    })
    const menu = await (publicMenuHandler as Handler)(createMockEvent({ siteId: SITE, params: { location: 'footer' } }) as unknown as H3Event) as { items: { label: string; style?: string }[] }
    expect(menu.items.map(i => [i.label, i.style])).toEqual([['Services', undefined], ['Book', 'button']])

    const id = await seedMenu(SITE)
    const patch = (items: unknown) => (patchMenuHandler as Handler)(ev(editorId, { params: { id }, body: { items } }))
    await expect(patch([{ id: 'h', label: 'Services', type: 'heading', children: [] }])).resolves.toMatchObject({ ok: true })
    await expect(patch([{ id: 'h', label: ' ', type: 'heading', children: [] }])).rejects.toMatchObject({ statusCode: 422 })
    await expect(patch([{ id: 'p', label: 'P', type: 'url', url: '/p', children: [{ id: 'c', label: 'C', type: 'heading' }] }])).rejects.toMatchObject({ statusCode: 422 })
  })

  it('keeps every page link in a big menu (more than one D1 statement of ids)', async () => {
    const db = getCurrentTestDb()
    const typeId = await seedContentType(db, SITE, { slug: 'big-menu-page', name: 'Page', singularName: 'Page' })
    const children = []
    for (let n = 0; n < 120; n++) {
      const id = await seedContentItem(db, SITE, typeId, { slug: `big-${n}`, title: `Big ${n}`, status: 'published', visibility: 'public' })
      children.push({ id: `c${n}`, label: `Big ${n}`, type: 'page', contentId: id, slug: `big-${n}`, target: '_self' })
    }
    await seedMenu(SITE, {
      location: 'sidebar',
      updatedAt: '2999-01-01 00:00:00',
      items: [{ id: 'top', label: 'All', type: 'url', url: '/all', target: '_self', children }],
    })
    const menu = await (publicMenuHandler as Handler)(createMockEvent({ siteId: SITE, params: { location: 'sidebar' } }) as unknown as H3Event) as { items: { children: { path?: string }[] }[] }
    expect(menu.items[0]!.children).toHaveLength(120)
    expect(menu.items[0]!.children[119]!.path).toBe('/big-119')
  })

  it('gives a location to one menu only: taking it frees it from the other', async () => {
    const first = await seedMenu(SITE, { location: 'sidebar' })
    const second = await seedMenu(SITE, { location: null })
    await (patchMenuHandler as Handler)(ev(editorId, { params: { id: second }, body: { location: 'sidebar' } }))
    const db = getCurrentTestDb()
    expect((await db.query.menus.findFirst({ where: eq(menus.id, first) }))?.location).toBeNull()
    expect((await db.query.menus.findFirst({ where: eq(menus.id, second) }))?.location).toBe('sidebar')
  })

  it('refuses a javascript: link', async () => {
    const id = await seedMenu(SITE, { location: null })
    await expect((patchMenuHandler as Handler)(ev(editorId, { params: { id }, body: { items: [{ label: 'x', type: 'url', url: 'javascript:alert(1)', children: [] }] } })))
      .rejects.toMatchObject({ statusCode: 422 })
  })
})

describe('DELETE /api/v1/menus/:id', () => {
  it('deletes and purges the header location plus every page', async () => {
    const id = await seedMenu(SITE, { location: 'header' })
    await (deleteMenuHandler as Handler)(ev(editorId, { params: { id } }))
    expect(await getCurrentTestDb().query.menus.findFirst({ where: eq(menus.id, id) })).toBeUndefined()
    expect(mockPurgeEdge).toHaveBeenCalledWith(expect.anything(), ['/api/public/menus/header', `/api/public/menus/${id}`])
    expect(mockPurgeAllPages).toHaveBeenCalled()
  })

  it('a menu with no place: purges its own address and every page (a Links block may show it)', async () => {
    const id = await seedMenu(SITE, { location: null })
    await (deleteMenuHandler as Handler)(ev(editorId, { params: { id } }))
    expect(mockPurgeEdge).toHaveBeenCalledWith(expect.anything(), [`/api/public/menus/${id}`])
    expect(mockPurgeAllPages).toHaveBeenCalled()
  })
})

describe('notifications', () => {
  it('sendNotification persists a row; explicit false keeps it in-app only', async () => {
    await sendNotification({ siteId: SITE, userId: editorId, type: 'test', title: 'Hi', body: 'plain', sendEmailNotification: false, sendPush: false }, ev(editorId))
    expect(mockSendEmail).not.toHaveBeenCalled()
    expect(mockSendPush).not.toHaveBeenCalled()

    await sendNotification({
      siteId: SITE, userId: editorId, type: 'test', title: 'Alert', body: '<script>x</script>',
      sendEmailNotification: true, sendPush: true, pushUrl: '/admin',
    }, ev(editorId))

    const email = mockSendEmail.mock.calls[0][1] as TemplatedEmail
    expect(email.to).toBe('editor@mn.test')
    expect(email.subject).toBe('Alert')
    // The body reaches the template as plain text; the template escapes it.
    const { html } = renderEmailTemplate({ ...email.template, siteName: 'Test' })
    expect(html).not.toContain('<script>')
    expect(html).toContain('&lt;script&gt;')
    // Relative deep links become absolute for the email button.
    expect(email.template.action?.url).toMatch(/^https?:\/\/.+\/admin$/)
    expect(mockSendPush).toHaveBeenCalledWith(expect.anything(), editorId, expect.objectContaining({ url: '/admin' }))
  })

  it("leaves email and push to the person's preference (and the type's default) when not set", async () => {
    mockSendEmail.mockClear()
    mockSendPush.mockClear()
    // event.rsvp defaults to off for both channels.
    await sendNotification({ siteId: SITE, userId: editorId, type: 'event.rsvp', title: 'RSVP', body: 'b' }, ev(editorId))
    expect(mockSendEmail).not.toHaveBeenCalled()
    expect(mockSendPush).not.toHaveBeenCalled()
    // shop.order defaults to on: sent without the caller asking.
    await sendNotification({ siteId: SITE, userId: editorId, type: 'shop.order', title: 'Order', body: 'b' }, ev(editorId))
    expect(mockSendEmail).toHaveBeenCalledTimes(1)
    expect(mockSendPush).toHaveBeenCalledTimes(1)
  })

  it('does not fail when email or push delivery fails', async () => {
    mockSendEmail.mockRejectedValueOnce(new Error('smtp down'))
    mockSendPush.mockRejectedValueOnce(new Error('push down'))
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    await expect(sendNotification({
      siteId: SITE, userId: editorId, type: 't', title: 'T', body: 'B', sendEmailNotification: true, sendPush: true,
    }, ev(editorId))).resolves.toBeUndefined()
    spy.mockRestore()
  })

  it('lists only the caller\'s notifications on the current site', async () => {
    const db = getCurrentTestDb()
    await db.insert(notifications).values([
      { id: ulid(), siteId: SITE, userId: viewerId, type: 't', title: 'mine', body: 'b' },
      { id: ulid(), siteId: OTHER, userId: editorId, type: 't', title: 'other-site', body: 'b' },
    ])
    const res = await (listNotificationsHandler as Handler)(ev(editorId)) as { notifications: { title: string }[]; unreadCount: number }
    expect(res.notifications.length).toBeGreaterThan(0)
    expect(res.notifications.map(n => n.title)).not.toContain('mine')
    expect(res.notifications.map(n => n.title)).not.toContain('other-site')
    expect(res.unreadCount).toBeGreaterThan(0)
  })

  it('marks a notification read, but cannot mark someone else\'s', async () => {
    const db = getCurrentTestDb()
    const mine = ulid()
    const theirs = ulid()
    await db.insert(notifications).values([
      { id: mine, siteId: SITE, userId: editorId, type: 't', title: 'a', body: 'b' },
      { id: theirs, siteId: SITE, userId: viewerId, type: 't', title: 'a', body: 'b' },
    ])
    await (readNotificationHandler as Handler)(ev(editorId, { params: { id: mine } }))
    await (readNotificationHandler as Handler)(ev(editorId, { params: { id: theirs } }))

    const a = await db.query.notifications.findFirst({ where: eq(notifications.id, mine) })
    const b = await db.query.notifications.findFirst({ where: and(eq(notifications.id, theirs)) })
    expect(a?.readAt).not.toBeNull()
    expect(b?.readAt).toBeNull()
  })

  it('marks all of the caller\'s notifications read on this site, nobody else\'s', async () => {
    const db = getCurrentTestDb()
    const theirs = ulid()
    await db.insert(notifications).values([
      { id: ulid(), siteId: SITE, userId: editorId, type: 't', title: 'x', body: 'b' },
      { id: theirs, siteId: SITE, userId: viewerId, type: 't', title: 'y', body: 'b' },
    ])
    await (readNotificationHandler as Handler)(ev(editorId, { params: { id: 'all' } }))
    const res = await (listNotificationsHandler as Handler)(ev(editorId)) as { unreadCount: number }
    expect(res.unreadCount).toBe(0)
    expect((await db.query.notifications.findFirst({ where: eq(notifications.id, theirs) }))?.readAt).toBeNull()
  })
})

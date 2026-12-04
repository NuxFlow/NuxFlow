import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { contentItems } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem } from '../helpers/seed'
import { PREVIEW_COOKIE } from '../../server/utils/preview'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { default: previewLinkHandler } = await import('../../server/api/v1/content/[id]/preview-link.post')
const { default: previewTokenHandler } = await import('../../server/api/preview/[token].get')
const { default: pageHandler } = await import('../../server/api/public/pages/[...slug].get')
const { default: patchContentHandler } = await import('../../server/api/v1/content/[id].patch')

const SITE = 'site-preview-01'
let authorId: string
let typeId: string
let draftId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'preview.localhost' })
  authorId = await seedUser(db, { email: 'author@preview.test' })
  await seedRole(db, authorId, SITE, 'author')
  typeId = await seedContentType(db, SITE)
  draftId = await seedContentItem(db, SITE, typeId, {
    authorId, slug: 'upcoming-post', title: 'Upcoming Post', status: 'draft', publishedAt: null,
  })
  await seedContentItem(db, SITE, typeId, { slug: 'other-draft', title: 'Other Draft', status: 'draft', publishedAt: null })
})
afterAll(teardownTestDb)

type Handler = (e: H3Event) => Promise<unknown>

async function generateToken(): Promise<{ url: string; token: string }> {
  const { url } = await (previewLinkHandler as Handler)(createMockEvent({
    siteId: SITE,
    session: { user: { id: authorId, name: 'Author', email: 'author@preview.test' } },
    params: { id: draftId },
    headers: { host: 'preview.localhost' },
  }) as unknown as H3Event) as { url: string }
  return { url, token: url.split('/').pop()! }
}

function pageRequest(slug: string, cookies: Record<string, string> = {}) {
  return createMockEvent({ siteId: SITE, params: { slug }, cookies }) as unknown as H3Event & {
    _responseHeaders: Record<string, string>
  }
}

describe('draft preview links', () => {
  // The link has to point at the site the token belongs to — on a multi-site install the
  // deployment-wide siteUrl is some other site's domain.
  it('builds the preview link on the requesting site\'s own origin', async () => {
    const { url } = await generateToken()
    expect(url.startsWith('http://preview.localhost/api/preview/')).toBe(true)
  })

  it('sets an HttpOnly preview cookie and redirects to the item', async () => {
    const { token } = await generateToken()
    const setCookieSpy = vi.spyOn(globalThis as unknown as { setCookie: (...a: unknown[]) => void }, 'setCookie')
    const event = createMockEvent({ siteId: SITE, params: { token }, headers: { host: 'preview.localhost' } })
    await (previewTokenHandler as Handler)(event as unknown as H3Event)

    expect(setCookieSpy).toHaveBeenCalledWith(expect.anything(), PREVIEW_COOKIE, token, expect.objectContaining({ httpOnly: true }))
    expect(event._redirect).toEqual({ url: '/upcoming-post', code: 302 })
    setCookieSpy.mockRestore()
  })

  it('does not serve a draft without the preview cookie', async () => {
    await expect((pageHandler as Handler)(pageRequest('upcoming-post'))).rejects.toMatchObject({ statusCode: 404 })
  })

  // Previously the cookie was set but never read, so preview links always 404'd.
  it('serves the draft to a browser holding a valid preview cookie, uncached and noindex', async () => {
    const { token } = await generateToken()
    const event = pageRequest('upcoming-post', { [PREVIEW_COOKIE]: token })
    const page = await (pageHandler as Handler)(event) as { title: string }

    expect(page.title).toBe('Upcoming Post')
    expect(event._responseHeaders['Cache-Control']).toBe('private, no-store')
    expect(event._responseHeaders['X-Robots-Tag']).toBe('noindex')
  })

  it('does not let one item\'s token unlock a different draft', async () => {
    const { token } = await generateToken()
    await expect(
      (pageHandler as Handler)(pageRequest('other-draft', { [PREVIEW_COOKIE]: token })),
    ).rejects.toMatchObject({ statusCode: 404 })
  })

  // A link already sent to someone must keep working when the editor previews again.
  it('keeps the same link while it is valid, and gives it another 48 hours', async () => {
    const db = getCurrentTestDb()
    const first = await generateToken()
    const soon = new Date(Date.now() + 60 * 60 * 1000).toISOString()
    await db.update(contentItems).set({ previewTokenExpiresAt: soon }).where(eq(contentItems.id, draftId))

    const second = await generateToken()
    expect(second.token).toBe(first.token)
    const row = await db.query.contentItems.findFirst({ where: eq(contentItems.id, draftId) })
    expect(Date.parse(row!.previewTokenExpiresAt!)).toBeGreaterThan(Date.now() + 47 * 60 * 60 * 1000)

    const res = await (pageHandler as Handler)(pageRequest('upcoming-post', { [PREVIEW_COOKIE]: first.token }))
    expect(res).toMatchObject({ title: 'Upcoming Post' })
  })

  it('makes a new link once the old one has expired', async () => {
    const db = getCurrentTestDb()
    const first = await generateToken()
    await db.update(contentItems)
      .set({ previewTokenExpiresAt: new Date(Date.now() - 1000).toISOString() })
      .where(eq(contentItems.id, draftId))
    const second = await generateToken()
    expect(second.token).not.toBe(first.token)
  })

  it('rejects an expired token', async () => {
    const { token } = await generateToken()
    await getCurrentTestDb().update(contentItems)
      .set({ previewTokenExpiresAt: new Date(Date.now() - 1000).toISOString() })
      .where(eq(contentItems.id, draftId))
    await expect(
      (pageHandler as Handler)(pageRequest('upcoming-post', { [PREVIEW_COOKIE]: token })),
    ).rejects.toMatchObject({ statusCode: 404 })
  })

  it('prevents an author from minting preview links for another author draft or published/gated pages', async () => {
    const db = getCurrentTestDb()
    const otherAuthorId = await seedUser(db, { email: 'other-author@preview.test' })
    await seedRole(db, otherAuthorId, SITE, 'author')

    const otherAuthorsDraft = await seedContentItem(db, SITE, typeId, {
      authorId: otherAuthorId,
      slug: 'someone-elses-draft',
      title: 'Someone Else',
      status: 'draft',
      publishedAt: null,
    })
    await expect((previewLinkHandler as Handler)(createMockEvent({
      siteId: SITE,
      session: { user: { id: authorId, name: 'Author', email: 'author@preview.test' } },
      params: { id: otherAuthorsDraft },
      headers: { host: 'preview.localhost' },
    }) as unknown as H3Event)).rejects.toMatchObject({ statusCode: 403 })

    const publishedOwn = await seedContentItem(db, SITE, typeId, {
      authorId,
      slug: 'already-published',
      title: 'Published',
      status: 'published',
    })
    await expect((previewLinkHandler as Handler)(createMockEvent({
      siteId: SITE,
      session: { user: { id: authorId, name: 'Author', email: 'author@preview.test' } },
      params: { id: publishedOwn },
      headers: { host: 'preview.localhost' },
    }) as unknown as H3Event)).rejects.toMatchObject({ statusCode: 403 })
  })

  it('clears previewToken and previewTokenExpiresAt when publishing or changing visibility', async () => {
    const db = getCurrentTestDb()
    const editorId = await seedUser(db, { email: 'editor@preview.test' })
    await seedRole(db, editorId, SITE, 'editor')

    await generateToken()
    const before = await db.query.contentItems.findFirst({ where: eq(contentItems.id, draftId) })
    expect(before?.previewToken).toBeTruthy()

    await (patchContentHandler as Handler)(createMockEvent({
      siteId: SITE,
      session: { user: { id: editorId, name: 'Editor', email: 'editor@preview.test' } },
      params: { id: draftId },
      body: { status: 'published' },
    }) as unknown as H3Event)

    const after = await db.query.contentItems.findFirst({ where: eq(contentItems.id, draftId) })
    expect(after?.previewToken).toBeNull()
    expect(after?.previewTokenExpiresAt).toBeNull()
  })
})

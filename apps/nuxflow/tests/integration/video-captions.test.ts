/**
 * Video captions (WebVTT tracks on Cloudflare Stream): list, upload, delete.
 * Stream's API is faked at fetch(); what's checked is the route's own rules — role, site
 * scoping, language code and file checks — and that it calls the right Stream URL.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { auditLogs } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedRole, seedSetting, seedSite, seedUser, seedVideoAsset } from '../helpers/seed'
import listHandler from '../../server/api/v1/media/video/[id]/captions.get'
import uploadHandler from '../../server/api/v1/media/video/[id]/captions.post'
import deleteHandler from '../../server/api/v1/media/video/[id]/captions/[lang].delete'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

type Handler = (e: H3Event) => Promise<unknown>

const SITE = 'site-captions-01'
const OTHER = 'site-captions-02'
const NO_STREAM = 'site-captions-03'
let editorId: string
let viewerId: string
let videoId: string
let otherVideoId: string
let unconfiguredVideoId: string

const calls: Array<{ url: string; method: string }> = []
function fakeStream(status = 200, body: unknown = { success: true, result: [] }) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, method: init.method ?? 'GET' })
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  }))
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  for (const [id, domain] of [[SITE, 'cap1.localhost'], [OTHER, 'cap2.localhost'], [NO_STREAM, 'cap3.localhost']]) {
    await seedSite(db, { id, domain })
  }
  editorId = await seedUser(db, { name: 'Ed', email: 'ed@captions.test' })
  viewerId = await seedUser(db, { name: 'Vi', email: 'vi@captions.test' })
  for (const site of [SITE, OTHER, NO_STREAM]) await seedRole(db, editorId, site, 'editor')
  await seedRole(db, viewerId, SITE, 'viewer')
  await seedSetting(db, SITE, 'cloudflare.account_id', 'acct123')
  await seedSetting(db, SITE, 'cloudflare.stream_token', 'tok123')
  videoId = await seedVideoAsset(db, SITE, { cloudflareStreamId: 'uid-site', streamAccount: 'site' })
  otherVideoId = await seedVideoAsset(db, OTHER, { cloudflareStreamId: 'uid-other', streamAccount: 'site' })
  unconfiguredVideoId = await seedVideoAsset(db, NO_STREAM, { cloudflareStreamId: 'uid-none', streamAccount: 'site' })
})

afterAll(teardownTestDb)
afterEach(() => {
  vi.unstubAllGlobals()
  calls.length = 0
})

function ev(opts: { userId?: string; siteId?: string; params: Record<string, string>; formData?: FormData; method?: string }): H3Event {
  return createMockEvent({
    siteId: opts.siteId ?? SITE,
    method: opts.method ?? 'GET',
    session: { user: { id: opts.userId ?? editorId, name: 'U', email: 'u@captions.test' } },
    params: opts.params,
    formData: opts.formData,
  }) as unknown as H3Event
}

function vtt(language: string, content = 'WEBVTT\n\n00:00.000 --> 00:01.000\nHello\n'): FormData {
  const fd = new FormData()
  fd.append('language', language)
  fd.append('file', new File([content], `${language}.vtt`, { type: 'text/vtt' }))
  return fd
}

describe('video captions', () => {
  it('lists tracks for anyone on the team, from the right Stream video', async () => {
    fakeStream(200, { success: true, result: [{ language: 'en', label: 'English' }] })
    const res = await (listHandler as Handler)(ev({ userId: viewerId, params: { id: videoId } }))
    expect(res).toEqual({ captions: [{ language: 'en', label: 'English' }] })
    expect(calls[0]!.url).toBe('https://api.cloudflare.com/client/v4/accounts/acct123/stream/uid-site/captions')
  })

  it("404s for another site's video and 501s when the site has no Stream account", async () => {
    fakeStream()
    await expect((listHandler as Handler)(ev({ params: { id: otherVideoId } }))).rejects.toMatchObject({ statusCode: 404 })
    await expect((listHandler as Handler)(ev({ siteId: NO_STREAM, params: { id: unconfiguredVideoId } }))).rejects.toMatchObject({ statusCode: 501 })
    expect(calls).toHaveLength(0)
  })

  it('uploads a track (editor+), lower-casing the language, and audits it', async () => {
    fakeStream(200, { success: true, result: { language: 'pt-br', label: 'Portuguese' } })
    await expect((uploadHandler as Handler)(ev({ userId: viewerId, method: 'POST', params: { id: videoId }, formData: vtt('en') })))
      .rejects.toMatchObject({ statusCode: 403 })

    const res = await (uploadHandler as Handler)(ev({ method: 'POST', params: { id: videoId }, formData: vtt('PT-BR') }))
    expect(res).toEqual({ caption: { language: 'pt-br', label: 'Portuguese' } })
    expect(calls.at(-1)).toEqual({ url: 'https://api.cloudflare.com/client/v4/accounts/acct123/stream/uid-site/captions/pt-br', method: 'PUT' })
    const logs = await getCurrentTestDb().select().from(auditLogs).where(and(eq(auditLogs.resourceId, videoId), eq(auditLogs.resource, 'video_assets')))
    expect(logs.some(l => JSON.stringify(l.after).includes('captionAdded'))).toBe(true)
  })

  it.each([
    ['a bad language code', vtt('english!')],
    ['a path in the language', vtt('../x')],
    ['no file', (() => { const fd = new FormData(); fd.append('language', 'en'); return fd })()],
  ])('rejects %s without calling Stream', async (_label, fd) => {
    fakeStream()
    await expect((uploadHandler as Handler)(ev({ method: 'POST', params: { id: videoId }, formData: fd }))).rejects.toMatchObject({ statusCode: 400 })
    expect(calls).toHaveLength(0)
  })

  it('rejects a caption file over 2 MB (413)', async () => {
    fakeStream()
    await expect((uploadHandler as Handler)(ev({ method: 'POST', params: { id: videoId }, formData: vtt('en', 'x'.repeat(2 * 1024 * 1024 + 1)) })))
      .rejects.toMatchObject({ statusCode: 413 })
    expect(calls).toHaveLength(0)
  })

  it('passes a Stream refusal back as 502', async () => {
    fakeStream(400, { success: false, errors: [{ message: 'Invalid WebVTT' }] })
    await expect((uploadHandler as Handler)(ev({ method: 'POST', params: { id: videoId }, formData: vtt('en') })))
      .rejects.toMatchObject({ statusCode: 502 })
  })

  it('deletes a track (a track already gone counts as deleted)', async () => {
    fakeStream(404, {})
    await (deleteHandler as Handler)(ev({ method: 'DELETE', params: { id: videoId, lang: 'en' } }))
    expect(calls.at(-1)).toEqual({ url: 'https://api.cloudflare.com/client/v4/accounts/acct123/stream/uid-site/captions/en', method: 'DELETE' })
    await expect((deleteHandler as Handler)(ev({ userId: viewerId, method: 'DELETE', params: { id: videoId, lang: 'en' } })))
      .rejects.toMatchObject({ statusCode: 403 })
  })
})

/**
 * Integration tests for AI routes.
 *
 * External AI provider calls are fully mocked; the real test DB is used
 * only for routes that query it (alt-text looks up the media row).
 *
 * All AI routes go through the same getAiSdkModel + generateText/generateObject
 * (Vercel AI SDK) path — there is no separate hand-rolled provider abstraction.
 *
 * Routes covered:
 *   POST /api/v1/ai/seo-suggest      — uses getAiSdkModel + generateText
 *   POST /api/v1/ai/alt-text         — uses getAiSdkModel + generateText + media DB lookup
 *   POST /api/v1/ai/generate-content — uses getAiSdkModel + generateText
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { eq, and } from 'drizzle-orm'
import { media, auditLogs, taxonomies, taxonomyTerms } from '@nuxflow/db/schema'
import { ulid } from 'ulid'
import type * as AiSdk from '../../server/utils/ai-sdk'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedMedia, seedContentType, seedContentItem } from '../helpers/seed'
import seoSuggestHandler from '../../server/api/v1/ai/seo-suggest.post'
import altTextHandler from '../../server/api/v1/ai/alt-text.post'
import improveHandler from '../../server/api/v1/ai/improve.post'
import bulkAltTextHandler from '../../server/api/v1/ai/bulk-alt-text.post'
import generateContentHandler from '../../server/api/v1/ai/generate-content.post'
import readabilityHandler from '../../server/api/v1/ai/readability.post'
import suggestTermsHandler from '../../server/api/v1/ai/suggest-terms.post'
import suggestFocalPointHandler from '../../server/api/v1/ai/suggest-focal-point.post'
import generateCanvasHandler from '../../server/api/v1/ai/generate-canvas.post'
import type { ZodType } from 'zod'
import { nonBooleanAdditionalProperties } from '../helpers/ai-schema'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

vi.mock('../../server/utils/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue(undefined),
}))

// Hoist mock functions so vi.mock factory closures can capture them
const { mockGetAiSdkModel, mockGenerateText, mockGenerateObject, mockLoadImageBytesForAi } = vi.hoisted(() => ({
  mockGetAiSdkModel: vi.fn(),
  mockGenerateText: vi.fn(),
  // improve/seo-suggest now use generateObject (schema-enforced) instead of generateText +
  // manual JSON.parse — same pattern grammar.post.ts/generate-canvas.post.ts already used.
  mockGenerateObject: vi.fn(),
  // alt-text/bulk-alt-text now fetch the actual image bytes before calling generateText —
  // mocked here so tests never make a real network call to a media item's (fake) URL.
  mockLoadImageBytesForAi: vi.fn(),
}))

vi.mock('../../server/utils/ai-sdk', async () => {
  // The pure helpers are the real ones; only provider access is mocked.
  const actual = await vi.importActual<typeof AiSdk>('../../server/utils/ai-sdk')
  return {
  isVisionImageType: actual.isVisionImageType,
  VISION_IMAGE_TYPES: actual.VISION_IMAGE_TYPES,
  VISION_IMAGE_TYPE_MESSAGE: actual.VISION_IMAGE_TYPE_MESSAGE,
  isSystemicAiError: actual.isSystemicAiError,
  findAllowanceError: actual.findAllowanceError,
  getAiSdkModel: mockGetAiSdkModel,
  requireAiSdkModel: async (...args: unknown[]) => {
    const model = await mockGetAiSdkModel(...args)
    if (!model) {
      const err = new Error('No AI provider configured. Add an API key in Settings → AI.') as Error & { statusCode: number }
      err.statusCode = 503
      throw err
    }
    return model
  },
  aiErrorMessage: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  callAiOrThrow: async <T>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn()
    } catch (err) {
      const e = new Error(err instanceof Error ? err.message : String(err)) as Error & { statusCode: number }
      e.statusCode = 502
      throw e
    }
  },
  loadImageBytesForAi: mockLoadImageBytesForAi,
  }
})

vi.mock('ai', () => ({
  generateText: mockGenerateText,
  generateObject: mockGenerateObject,
}))

const SITE = 'site-ai-01'
let userId: string
let editorId: string
let viewerId: string
let mediaId: string

type HandlerFn = (e: H3Event) => Promise<unknown>

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()

  await seedSite(db, { id: SITE, domain: 'ai.localhost' })
  userId = await seedUser(db, { email: 'author@ai.test' })
  await seedRole(db, userId, SITE, 'author')
  editorId = await seedUser(db, { email: 'editor@ai.test' })
  await seedRole(db, editorId, SITE, 'editor')
  viewerId = await seedUser(db, { email: 'viewer@ai.test' })
  await seedRole(db, viewerId, SITE, 'viewer')
  mediaId = await seedMedia(db, SITE, {
    originalName: 'hero-photo.jpg',
    mimeType: 'image/jpeg',
    url: 'https://example.com/hero-photo.jpg',
  })
})

afterAll(teardownTestDb)

function mkEvent(body: unknown) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: userId, name: 'Author', email: 'author@ai.test' } },
    body,
  }) as unknown as H3Event
}

function mkViewerEvent(body: unknown) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: viewerId, name: 'Viewer', email: 'viewer@ai.test' } },
    body,
  }) as unknown as H3Event
}

function mkEditorEvent(body: unknown) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: editorId, name: 'Editor', email: 'editor@ai.test' } },
    body,
  }) as unknown as H3Event
}

// ---------------------------------------------------------------------------
// POST /api/v1/ai/seo-suggest
// ---------------------------------------------------------------------------

describe('POST /api/v1/ai/seo-suggest', () => {
  it('returns 503 when no AI model is configured', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(null)

    await expect(
      (seoSuggestHandler as HandlerFn)(mkEditorEvent({ title: 'My Article' })),
    ).rejects.toMatchObject({ statusCode: 503 })
  })

  it('returns seoTitle and seoDescription from the schema-validated AI response', async () => {
    const fakeModel = Symbol('fake-model')
    mockGetAiSdkModel.mockResolvedValueOnce(fakeModel)
    mockGenerateObject.mockResolvedValueOnce({
      object: { title: 'AI Generated Title', description: 'AI Generated Description' },
    })

    const result = await (seoSuggestHandler as HandlerFn)(
      mkEditorEvent({ title: 'My Article', body: 'Some content about dogs.' }),
    ) as { seoTitle: string; seoDescription: string }

    expect(result.seoTitle).toBe('AI Generated Title')
    expect(result.seoDescription).toBe('AI Generated Description')
  })

  // generateObject enforces the schema at the provider-call level (with the AI SDK's own
  // internal retry/repair), so a response that can't be coerced into shape is a genuine
  // provider-call failure now, not a "parse what we got" fallback — it surfaces as the same
  // 502 path as any other AI SDK error, covered by the test below.
  it('returns 502 when the AI SDK throws', async () => {
    const fakeModel = Symbol('fake-model')
    mockGetAiSdkModel.mockResolvedValueOnce(fakeModel)
    mockGenerateObject.mockRejectedValueOnce(new Error('Provider network error'))

    await expect(
      (seoSuggestHandler as HandlerFn)(mkEditorEvent({ title: 'Error Test' })),
    ).rejects.toMatchObject({ statusCode: 502 })
  })

  it('returns a validation error when title is missing', async () => {
    await expect(
      (seoSuggestHandler as HandlerFn)(mkEditorEvent({ body: 'some content without a title' })),
    ).rejects.toThrow()
  })
})

// ---------------------------------------------------------------------------
// POST /api/v1/ai/alt-text
// ---------------------------------------------------------------------------

describe('POST /api/v1/ai/alt-text', () => {
  it('returns 503 when no AI model is configured', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(null)

    await expect(
      (altTextHandler as HandlerFn)(mkEditorEvent({ mediaId })),
    ).rejects.toMatchObject({ statusCode: 503 })
  })

  it('returns 404 when the media item does not exist', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))

    await expect(
      (altTextHandler as HandlerFn)(mkEditorEvent({ mediaId: 'nonexistent-media-id-00000' })),
    ).rejects.toMatchObject({ statusCode: 404 })
  })

  it('returns trimmed alt text from the AI SDK', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockLoadImageBytesForAi.mockResolvedValueOnce({ data: new Uint8Array([1, 2, 3]), mediaType: 'image/jpeg' })
    mockGenerateText.mockResolvedValueOnce({ text: '  A cheerful person smiling at the camera  ' })

    const result = await (altTextHandler as HandlerFn)(mkEditorEvent({ mediaId })) as { altText: string }

    expect(result.altText).toBe('A cheerful person smiling at the camera')
  })

  it('refuses formats vision models cannot read (SVG) before calling the model', async () => {
    const svgId = await seedMedia(getCurrentTestDb(), SITE, { originalName: 'icon.svg', mimeType: 'image/svg+xml' })
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))

    await expect(
      (altTextHandler as HandlerFn)(mkEditorEvent({ mediaId: svgId })),
    ).rejects.toMatchObject({ statusCode: 422 })
  })

  it('sends the fetched image bytes alongside a filename-context prompt', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    const fakeImage = { data: new Uint8Array([1, 2, 3]), mediaType: 'image/jpeg' }
    mockLoadImageBytesForAi.mockResolvedValueOnce(fakeImage)
    mockGenerateText.mockResolvedValueOnce({ text: 'Alt text result' })

    await (altTextHandler as HandlerFn)(mkEditorEvent({ mediaId }))

    // The model must actually receive the image, not just a filename-only text prompt —
    // this is the exact "looks done but doesn't look at the image" gap being fixed.
    expect(mockLoadImageBytesForAi).toHaveBeenCalledWith(expect.anything(), 'https://example.com/hero-photo.jpg', 'image/jpeg')
    const [callArgs] = mockGenerateText.mock.calls.at(-1) as [Record<string, unknown>]
    const messages = callArgs.messages as Array<{ content: Array<{ type: string; text?: string; image?: unknown }> }>
    const textPart = messages[0]!.content.find(p => p.type === 'text')
    const imagePart = messages[0]!.content.find(p => p.type === 'image')
    expect(textPart?.text).toContain('hero-photo.jpg')
    expect(imagePart?.image).toBe(fakeImage.data)
  })
})

// ---------------------------------------------------------------------------
// POST /api/v1/ai/improve
// ---------------------------------------------------------------------------

describe('POST /api/v1/ai/improve', () => {
  it('returns 503 when no AI model is configured', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(null)

    await expect(
      (improveHandler as HandlerFn)(mkEditorEvent({ text: 'Some text', instruction: 'improve' })),
    ).rejects.toMatchObject({ statusCode: 503 })
  })

  it('returns the schema-validated array of alternatives', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateObject.mockResolvedValueOnce({ object: { alternatives: ['Alt 1', 'Alt 2', 'Alt 3'] } })

    const result = await (improveHandler as HandlerFn)(
      mkEditorEvent({ text: 'Some text', instruction: 'shorten' }),
    ) as { alternatives: string[] }

    expect(result.alternatives).toEqual(['Alt 1', 'Alt 2', 'Alt 3'])
  })

  it('returns 502 when the AI SDK throws', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateObject.mockRejectedValueOnce(new Error('Rate limited'))

    await expect(
      (improveHandler as HandlerFn)(mkEditorEvent({ text: 'Some text' })),
    ).rejects.toMatchObject({ statusCode: 502 })
  })

  it('keeps the first three when the model returns more, and drops blank ones', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateObject.mockResolvedValueOnce({ object: { alternatives: [' A ', '', 'B', 'C', 'D'] } })

    const result = await (improveHandler as HandlerFn)(mkEditorEvent({ text: 'Some text' })) as { alternatives: string[] }
    expect(result.alternatives).toEqual(['A', 'B', 'C'])
  })
})

// ---------------------------------------------------------------------------
// POST /api/v1/ai/bulk-alt-text
// ---------------------------------------------------------------------------

describe('POST /api/v1/ai/bulk-alt-text', () => {
  // The route now handles one small batch inline per request (the media page loops while
  // `hasMore`) instead of a waitUntil() background job, whose 30 s budget a batch of
  // vision calls couldn't fit — so these assert on the response and DB directly.
  it('returns 503 when no AI model is configured', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(null)

    await expect(
      (bulkAltTextHandler as HandlerFn)(mkEditorEvent({})),
    ).rejects.toMatchObject({ statusCode: 503 })
  })

  it('processes only the requested image, skipping non-image media, and writes one audit log row for the batch', async () => {
    const db = getCurrentTestDb()
    const docId = await seedMedia(db, SITE, { originalName: 'brochure.pdf', mimeType: 'application/pdf' })

    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockLoadImageBytesForAi.mockResolvedValueOnce({ data: new Uint8Array([1, 2, 3]), mediaType: 'image/jpeg' })
    mockGenerateText.mockResolvedValueOnce({ text: '  Generated alt text ' })

    const result = await (bulkAltTextHandler as HandlerFn)(
      mkEditorEvent({ mediaIds: [mediaId, docId] }),
    ) as { processed: number; skipped: number; updated: { id: string; altText: string }[]; failed: string[]; hasMore: boolean }

    expect(result).toMatchObject({ processed: 1, skipped: 0, failed: [], hasMore: false })
    expect(result.updated).toEqual([{ id: mediaId, altText: 'Generated alt text' }])

    const updated = await db.query.media.findFirst({ where: eq(media.id, mediaId) })
    expect(updated?.altText).toBe('Generated alt text')

    const [logEntry] = await db.select().from(auditLogs)
      .where(and(eq(auditLogs.resource, 'media'), eq(auditLogs.resourceId, 'bulk-alt-text')))
    expect(logEntry).toBeDefined()
    expect(logEntry.action).toBe('ai_assisted_update')
    expect(logEntry.after).toMatchObject({ siteId: SITE, processed: 1, skipped: 0, total: 1 })
  })

  it('logs and reports a failed image instead of silently dropping it', async () => {
    const db = getCurrentTestDb()
    const failId = await seedMedia(db, SITE, { originalName: 'will-fail.jpg', mimeType: 'image/jpeg' })
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockLoadImageBytesForAi.mockResolvedValueOnce({ data: new Uint8Array([1, 2, 3]), mediaType: 'image/jpeg' })
    mockGenerateText.mockRejectedValueOnce(new Error('Provider rate limited'))

    const result = await (bulkAltTextHandler as HandlerFn)(
      mkEditorEvent({ mediaIds: [failId] }),
    ) as { processed: number; skipped: number; failed: string[] }

    expect(result).toMatchObject({ processed: 0, skipped: 1, failed: [failId] })
    expect(consoleErrorSpy).toHaveBeenCalledWith(expect.stringContaining(failId), expect.any(Error))
    consoleErrorSpy.mockRestore()
  })

  it('stops the run with the real reason when the provider rejects the key, keeping images already done', async () => {
    const db = getCurrentTestDb()
    // Ids that sort against the order they're picked in: images are described in the order
    // chosen, not the database's. (Random ULIDs made this test fail now and then on CI.)
    const okId = await seedMedia(db, SITE, { id: '01ZZZZZZZZZZZZZZZZZZZZZOK1', originalName: 'ok.jpg', mimeType: 'image/jpeg' })
    const badId = await seedMedia(db, SITE, { id: '01AAAAAAAAAAAAAAAAAAAABAD1', originalName: 'bad.jpg', mimeType: 'image/jpeg' })
    const neverId = await seedMedia(db, SITE, { id: '01AAAAAAAAAAAAAAAAAAAANEV1', originalName: 'never.jpg', mimeType: 'image/jpeg' })
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockGenerateText.mockClear()

    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockLoadImageBytesForAi.mockResolvedValue({ data: new Uint8Array([1, 2, 3]), mediaType: 'image/jpeg' })
    mockGenerateText
      .mockResolvedValueOnce({ text: 'A described image' })
      .mockRejectedValueOnce(Object.assign(new Error('Incorrect API key'), { statusCode: 401 }))

    await expect(
      (bulkAltTextHandler as HandlerFn)(mkEditorEvent({ mediaIds: [okId, badId, neverId] })),
    ).rejects.toMatchObject({ statusCode: 502 })

    const rows = await db.query.media.findMany({ where: eq(media.siteId, SITE) })
    expect(rows.find(r => r.id === okId)?.altText).toBe('A described image')
    // Never attempted: the run stopped at the key error instead of failing every image.
    expect(mockGenerateText).toHaveBeenCalledTimes(2)
    expect(rows.find(r => r.id === neverId)?.altText ?? null).toBeNull()
    consoleErrorSpy.mockRestore()
    mockLoadImageBytesForAi.mockReset()
  })

  it('never picks images the vision models cannot read (SVG)', async () => {
    const db = getCurrentTestDb()
    const svgId = await seedMedia(db, SITE, { originalName: 'logo.svg', mimeType: 'image/svg+xml' })
    mockGenerateText.mockClear()
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))

    const result = await (bulkAltTextHandler as HandlerFn)(mkEditorEvent({ mediaIds: [svgId] })) as { processed: number; skipped: number }
    expect(result).toMatchObject({ processed: 0, skipped: 0 })
    expect(mockGenerateText).not.toHaveBeenCalled()
  })

  it('handles a small batch per call, reports hasMore, and skips ids that already failed', async () => {
    const db = getCurrentTestDb()
    const batchSite = 'site-ai-batch-01'
    await seedSite(db, { id: batchSite, domain: 'ai-batch.localhost' })
    const batchEditorId = await seedUser(db, { email: 'editor@ai-batch.test' })
    await seedRole(db, batchEditorId, batchSite, 'editor')
    for (let i = 0; i < 7; i++) {
      await seedMedia(db, batchSite, { originalName: `batch-${i}.jpg`, mimeType: 'image/jpeg' })
    }

    mockGetAiSdkModel.mockResolvedValue(Symbol('fake-model'))
    mockLoadImageBytesForAi.mockResolvedValue({ data: new Uint8Array([1, 2, 3]), mediaType: 'image/jpeg' })
    mockGenerateText.mockResolvedValue({ text: 'Generated alt text' })

    const call = (body: unknown) => (bulkAltTextHandler as HandlerFn)(createMockEvent({
      siteId: batchSite,
      session: { user: { id: batchEditorId, name: 'Batch Editor', email: 'editor@ai-batch.test' } },
      body,
    }) as unknown as H3Event) as Promise<{ processed: number; hasMore: boolean }>

    const first = await call({})
    expect(first).toMatchObject({ processed: 5, hasMore: true })

    // The remaining two untagged images; skipIds excludes one of them.
    const untagged = (await db.query.media.findMany({ where: eq(media.siteId, batchSite) })).filter(r => !r.altText)
    expect(untagged).toHaveLength(2)
    const second = await call({ skipIds: [untagged[0]!.id] })
    expect(second).toMatchObject({ processed: 1, hasMore: false })

    const rows = await db.query.media.findMany({ where: eq(media.siteId, batchSite) })
    expect(rows.filter(r => !r.altText).map(r => r.id)).toEqual([untagged[0]!.id])
  })
})

// ---------------------------------------------------------------------------
// POST /api/v1/ai/generate-content
// ---------------------------------------------------------------------------

describe('POST /api/v1/ai/generate-content', () => {
  it('returns 503 when no AI SDK model is configured', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(null)

    await expect(
      (generateContentHandler as HandlerFn)(
        mkEditorEvent({ description: 'Write about sustainable travel', tone: 'professional', format: 'prose' }),
      ),
    ).rejects.toMatchObject({ statusCode: 503 })
  })

  it('returns trimmed HTML from the AI SDK generateText call', async () => {
    const fakeModel = Symbol('fake-model')
    mockGetAiSdkModel.mockResolvedValueOnce(fakeModel)
    mockGenerateText.mockResolvedValueOnce({ text: '  <p>Sustainable travel matters.</p>  ' })

    const result = await (generateContentHandler as HandlerFn)(
      mkEditorEvent({ description: 'Write about sustainable travel', tone: 'professional', format: 'prose' }),
    ) as { html: string }

    expect(result.html).toBe('<p>Sustainable travel matters.</p>')
  })

  it('strips a markdown code fence the model wrapped round the HTML', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateText.mockResolvedValueOnce({ text: '```html\n<h2>Title</h2>\n<p>Body</p>\n```' })

    const result = await (generateContentHandler as HandlerFn)(mkEditorEvent({ description: 'A post about bees' })) as { html: string }
    expect(result.html).toBe('<h2>Title</h2>\n<p>Body</p>')
  })

  it('passes the model and system prompt to generateText', async () => {
    const fakeModel = Symbol('fake-model-2')
    mockGetAiSdkModel.mockResolvedValueOnce(fakeModel)
    mockGenerateText.mockResolvedValueOnce({ text: '<p>Content</p>' })

    await (generateContentHandler as HandlerFn)(
      mkEditorEvent({ description: 'Write something', tone: 'casual', format: 'listicle' }),
    )

    const [callArgs] = mockGenerateText.mock.calls.at(-1) as [Record<string, unknown>]
    expect(callArgs.model).toBe(fakeModel)
    expect(typeof callArgs.system).toBe('string')
    expect((callArgs.system as string).length).toBeGreaterThan(0)
  })

  it('returns a validation error when description is too short', async () => {
    await expect(
      (generateContentHandler as HandlerFn)(mkEditorEvent({ description: 'Hi' })),
    ).rejects.toThrow()
  })

  it('returns 502 when the AI SDK throws', async () => {
    const fakeModel = Symbol('fake-model-3')
    mockGetAiSdkModel.mockResolvedValueOnce(fakeModel)
    mockGenerateText.mockRejectedValueOnce(new Error('Rate limit exceeded'))

    await expect(
      (generateContentHandler as HandlerFn)(
        mkEditorEvent({ description: 'Write about something interesting', tone: 'friendly', format: 'howto' }),
      ),
    ).rejects.toMatchObject({ statusCode: 502 })
  })

  // AI writing help is for people who write (author+): it only suggests, nothing is saved.
  // A viewer, who can't write, must still be refused.
  it('rejects a viewer — AI writing help is for authors and up', async () => {
    await expect(
      (generateContentHandler as HandlerFn)(
        mkViewerEvent({ description: 'Write about something interesting', tone: 'friendly', format: 'howto' }),
      ),
    ).rejects.toMatchObject({ statusCode: 403 })
  })
})

// ---------------------------------------------------------------------------
// POST /api/v1/ai/generate-canvas
//
// A thin route now — its actual block-generation logic lives in
// server/utils/canvas-generation.ts, shared with (and more thoroughly exercised by)
// the job-queue flow in ai-generate-jobs.test.ts. These are route-contract tests only:
// auth/validation/error shape, not a re-test of generateCanvasBlocks() itself.
// ---------------------------------------------------------------------------

describe('POST /api/v1/ai/generate-canvas', () => {
  it('returns 503 when no AI model is configured', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(null)
    await expect(
      (generateCanvasHandler as HandlerFn)(mkEditorEvent({ description: 'A landing page for a coffee shop' })),
    ).rejects.toMatchObject({ statusCode: 503 })
  })

  it('lets an author generate a page (it only suggests; nothing is saved)', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateObject.mockResolvedValueOnce({
      object: { title: 'Home', slug: 'home', blocks: [{ type: 'canvas-hero', props: [{ key: 'headline', value: 'Welcome' }], children: [] }] },
    })
    await expect((generateCanvasHandler as HandlerFn)(mkEvent({ description: 'A landing page for a coffee shop' }))).resolves.toBeDefined()
  })

  it('rejects a viewer — requires author or above', async () => {
    await expect(
      (generateCanvasHandler as HandlerFn)(mkViewerEvent({ description: 'A landing page for a coffee shop' })),
    ).rejects.toMatchObject({ statusCode: 403 })
  })

  it('returns a validation error when description is too short', async () => {
    await expect(
      (generateCanvasHandler as HandlerFn)(mkEditorEvent({ description: 'Hi' })),
    ).rejects.toThrow()
  })

  it('returns the generated canvas blocks with server-assigned ULIDs', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateObject.mockResolvedValueOnce({
      object: { title: 'Home', slug: 'home', blocks: [{ type: 'canvas-hero', props: [{ key: 'headline', value: 'Welcome' }], children: [] }] },
    })

    const result = await (generateCanvasHandler as HandlerFn)(
      mkEditorEvent({ description: 'A landing page for a coffee shop', tone: 'friendly', pageGoal: 'landing' }),
    ) as { type: string; blocks: { id: string; type: string; props: Record<string, unknown> }[] }

    expect(result.type).toBe('canvas')
    expect(result.blocks).toHaveLength(1)
    expect(result.blocks[0].type).toBe('canvas-hero')
    expect(result.blocks[0].props.headline).toBe('Welcome')
    expect(typeof result.blocks[0].id).toBe('string')
    expect(result.blocks[0].id.length).toBeGreaterThan(0)
  })

  it('cleans model output: drops unknown/excluded blocks and invalid values, serializes list fields', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateObject.mockResolvedValueOnce({
      object: {
        title: 'Page',
        slug: 'page',
        blocks: [
          { type: 'canvas-made-up', props: [{ key: 'headline', value: 'x' }], children: [] },
          // The site layout renders the footer — a generated one would be a second footer.
          { type: 'canvas-footer', props: [{ key: 'logoText', value: 'Acme' }], children: [] },
          {
            type: 'canvas-accordion',
            props: [
              { key: 'itemsJson', value: JSON.stringify([{ question: 'Q1?', answer: 'A1', extra: 'dropped' }]) },
              { key: 'bgColor', value: 'not-a-colour' },
              { key: 'madeUpProp', value: 'true' },
            ],
            children: [],
          },
          { type: 'canvas-button', props: [{ key: 'label', value: 'Go' }, { key: 'url', value: 'javascript:alert(1)' }, { key: 'size', value: 'huge' }], children: [] },
        ],
      },
    })

    const result = await (generateCanvasHandler as HandlerFn)(
      mkEditorEvent({ description: 'An FAQ page for a coffee shop' }),
    ) as { blocks: { type: string; props: Record<string, unknown> }[] }

    expect(result.blocks.map(b => b.type)).toEqual(['canvas-accordion', 'canvas-button'])
    const [accordion, button] = result.blocks
    expect(JSON.parse(accordion!.props.itemsJson as string)).toEqual([{ question: 'Q1?', answer: 'A1' }])
    expect(accordion!.props.bgColor).toBeUndefined()
    expect(accordion!.props.madeUpProp).toBeUndefined()
    expect(button!.props.label).toBe('Go')
    // Unsafe URL and out-of-range select fall back to the block's defaults.
    expect(button!.props.url).not.toBe('javascript:alert(1)')
    expect(button!.props.size).not.toBe('huge')
  })

  it('builds the block catalog from the real block definitions', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateObject.mockResolvedValueOnce({ object: { title: 'Contact', slug: 'contact', blocks: [{ type: 'contact-form/form', props: [], children: [] }] } })

    await (generateCanvasHandler as HandlerFn)(mkEditorEvent({ description: 'A contact page for a coffee shop' }))

    const [args] = mockGenerateObject.mock.calls.at(-1) as [{ system: string }]
    expect(args.system).toContain('contact-form/form')
    expect(args.system).toContain('canvas-columns')
    expect(args.system).not.toMatch(/^canvas-footer /m)
    expect(args.system).not.toMatch(/^html-block\/html /m)
    expect(args.system).toMatch(/never build a footer/i)
  })

  it('returns 502 when the model returns nothing usable', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateObject.mockResolvedValueOnce({ object: { title: 'x', slug: 'x', blocks: [{ type: 'canvas-nope', props: [], children: [] }] } })

    await expect(
      (generateCanvasHandler as HandlerFn)(mkEditorEvent({ description: 'A landing page for a coffee shop' })),
    ).rejects.toMatchObject({ statusCode: 502 })
  })

  it('sends a schema DeepSeek and OpenAI strict mode accept (no record-shaped props)', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateObject.mockResolvedValueOnce({ object: { title: 'Page', slug: 'page', blocks: [{ type: 'canvas-text', props: [], children: [] }] } })

    await (generateCanvasHandler as HandlerFn)(mkEditorEvent({ description: 'A landing page for a coffee shop' }))

    const [args] = mockGenerateObject.mock.calls.at(-1) as [{ schema: ZodType }]
    expect(nonBooleanAdditionalProperties(args.schema)).toEqual([])
  })

  it('keeps the first 16 blocks of a longer page instead of failing it', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    const blocks = Array.from({ length: 20 }, (_, i) => ({ type: 'canvas-hero', props: [{ key: 'headline', value: `H${i}` }], children: [] }))
    mockGenerateObject.mockResolvedValueOnce({ object: { title: 'Page', slug: 'page', blocks } })

    const result = await (generateCanvasHandler as HandlerFn)(
      mkEditorEvent({ description: 'A landing page for a coffee shop' }),
    ) as { blocks: { props: Record<string, unknown> }[] }

    expect(result.blocks).toHaveLength(16)
    expect(result.blocks[15]!.props.headline).toBe('H15')
  })

  it('reads number and toggle fields from their text form', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateObject.mockResolvedValueOnce({
      object: { title: 'Page', slug: 'page', blocks: [{ type: 'canvas-spacer', props: [{ key: 'height', value: '48' }, { key: 'showLine', value: 'true' }], children: [] }] },
    })

    const result = await (generateCanvasHandler as HandlerFn)(
      mkEditorEvent({ description: 'A landing page for a coffee shop' }),
    ) as { blocks: { props: Record<string, unknown> }[] }

    expect(result.blocks[0]!.props).toMatchObject({ height: 48, showLine: true })
  })

  it('requests the "smart" quality tier', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateObject.mockResolvedValueOnce({ object: { title: 'Page', slug: 'page', blocks: [{ type: 'canvas-text', props: [], children: [] }] } })

    await (generateCanvasHandler as HandlerFn)(mkEditorEvent({ description: 'A landing page for a coffee shop' }))

    expect(mockGetAiSdkModel).toHaveBeenCalledWith(expect.anything(), 'smart', expect.objectContaining({ userId: editorId }))
  })
})

// ---------------------------------------------------------------------------
// POST /api/v1/ai/readability
// ---------------------------------------------------------------------------

describe('POST /api/v1/ai/readability', () => {
  it('returns 503 when no AI model is configured', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(null)
    await expect(
      (readabilityHandler as HandlerFn)(mkEditorEvent({ html: '<p>Some text.</p>' })),
    ).rejects.toMatchObject({ statusCode: 503 })
  })

  it('returns a default 100/N-A result without calling the model when the stripped text is empty', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))

    const result = await (readabilityHandler as HandlerFn)(
      mkEditorEvent({ html: '<img src="x.png"><br>' }),
    ) as { score: number; gradeLevel: string; issues: unknown[] }

    expect(result.score).toBe(100)
    expect(result.gradeLevel).toBe('N/A')
    expect(result.issues).toEqual([])
    expect(mockGenerateObject).not.toHaveBeenCalled()
  })

  it('scores English text with the real Flesch formulas, not the model\'s guess', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateObject.mockResolvedValueOnce({
      object: { score: 3, gradeLevel: 'Graduate', issues: [], summary: 'Fine.' },
    })

    const result = await (readabilityHandler as HandlerFn)(mkEditorEvent({
      html: '<h2>Our story</h2><p>We are a small cafe in the heart of the town. We roast our own beans and bake our bread each day. You can sit in the sun and read a book, or take a cup to go.</p>',
    })) as { score: number; gradeLevel: string; method: string; summary: string }

    expect(result.method).toBe('flesch')
    expect(result.score).toBeGreaterThan(70)
    expect(result.gradeLevel).toMatch(/grade$/)
    expect(result.summary).toBe('Fine.')
  })

  // Short text (and non-English text) falls back to the model's estimate.
  it('returns the schema-validated readability object from the AI response', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateObject.mockResolvedValueOnce({
      object: {
        score: 42,
        gradeLevel: 'College',
        issues: [{ type: 'long_sentence', excerpt: 'A very long sentence...', suggestion: 'Split it up.' }],
        summary: 'Moderately difficult to read.',
      },
    })

    const result = await (readabilityHandler as HandlerFn)(
      mkEditorEvent({ html: '<p>Some genuinely long and complex prose about many things at once.</p>' }),
    ) as { score: number; gradeLevel: string }

    expect(result.score).toBe(42)
    expect(result.gradeLevel).toBe('College')
  })

  it('strips HTML tags before sending text to the model', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateObject.mockResolvedValueOnce({
      object: { score: 90, gradeLevel: '5th grade', issues: [], summary: 'Easy to read.' },
    })

    await (readabilityHandler as HandlerFn)(mkEditorEvent({ html: '<p>Hello <strong>world</strong>.</p>' }))

    const [callArgs] = mockGenerateObject.mock.calls.at(-1) as [Record<string, unknown>]
    expect(callArgs.prompt as string).not.toContain('<p>')
    expect(callArgs.prompt as string).not.toContain('<strong>')
    // stripHtml() replaces each tag with a space (not deleted outright), so adjacent tags
    // leave a space behind — "Hello world ." not "Hello world." — harmless for an AI
    // prompt, but worth asserting the actual shape rather than an idealized one.
    expect(callArgs.prompt as string).toMatch(/Hello world\s*\./)
  })

  it('returns 502 when the AI SDK throws', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateObject.mockRejectedValueOnce(new Error('Provider error'))
    await expect(
      (readabilityHandler as HandlerFn)(mkEditorEvent({ html: '<p>Some text to analyze.</p>' })),
    ).rejects.toMatchObject({ statusCode: 502 })
  })
})

// ---------------------------------------------------------------------------
// POST /api/v1/ai/suggest-terms
// ---------------------------------------------------------------------------

describe('POST /api/v1/ai/suggest-terms', () => {
  it('returns 503 when no AI model is configured', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(null)
    await expect(
      (suggestTermsHandler as HandlerFn)(mkEditorEvent({ title: 'A post about gardening' })),
    ).rejects.toMatchObject({ statusCode: 503 })
  })

  it('returns empty results without calling the model when the site has no taxonomies yet', async () => {
    const db = getCurrentTestDb()
    const emptySite = `site-ai-no-tax-${ulid()}`
    await seedSite(db, { id: emptySite, domain: `${emptySite}.localhost` })
    const emptyEditorId = await seedUser(db, { email: `editor-${emptySite}@test.com` })
    await seedRole(db, emptyEditorId, emptySite, 'editor')

    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))

    const event = createMockEvent({
      siteId: emptySite,
      session: { user: { id: emptyEditorId, name: 'Editor', email: 'editor@test.com' } },
      body: { title: 'A post about gardening' },
    }) as unknown as H3Event

    const result = await (suggestTermsHandler as HandlerFn)(event) as { matchedTerms: unknown[]; newTermSuggestions: unknown[] }
    expect(result.matchedTerms).toEqual([])
    expect(result.newTermSuggestions).toEqual([])
    expect(mockGenerateObject).not.toHaveBeenCalled()
  })

  it('maps matchedIndexes back to real term rows, ignoring any out-of-range index', async () => {
    const db = getCurrentTestDb()
    const taxId = ulid()
    await db.insert(taxonomies).values({ id: taxId, siteId: SITE, slug: 'topics', name: 'Topics' })
    const term1 = ulid()
    const term2 = ulid()
    await db.insert(taxonomyTerms).values([
      { id: term1, taxonomyId: taxId, slug: 'gardening', name: 'Gardening' },
      { id: term2, taxonomyId: taxId, slug: 'cooking', name: 'Cooking' },
    ])

    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateObject.mockResolvedValueOnce({
      object: {
        // index 0 = gardening (the real first candidate), 99 = out of range and must be
        // silently dropped rather than crashing or fabricating a term.
        matchedIndexes: [0, 99],
        newTermSuggestions: [{ taxonomySlug: 'topics', name: 'Composting' }],
      },
    })

    const result = await (suggestTermsHandler as HandlerFn)(
      mkEditorEvent({ title: 'How to grow tomatoes' }),
    ) as { matchedTerms: { id: string; name: string; taxonomyId: string; taxonomySlug: string }[]; newTermSuggestions: unknown[] }

    expect(result.matchedTerms).toEqual([{ id: term1, name: 'Gardening', taxonomyId: taxId, taxonomySlug: 'topics' }])
    expect(result.newTermSuggestions).toEqual([{ taxonomySlug: 'topics', name: 'Composting' }])
  })
})

// ---------------------------------------------------------------------------
// POST /api/v1/ai/suggest-focal-point
// ---------------------------------------------------------------------------

describe('POST /api/v1/ai/suggest-focal-point', () => {
  it('returns 503 when no AI model is configured', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(null)
    await expect(
      (suggestFocalPointHandler as HandlerFn)(mkEditorEvent({ mediaId })),
    ).rejects.toMatchObject({ statusCode: 503 })
  })

  it('returns 404 when the media item does not exist', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    await expect(
      (suggestFocalPointHandler as HandlerFn)(mkEditorEvent({ mediaId: 'nonexistent-media-id-00000' })),
    ).rejects.toMatchObject({ statusCode: 404 })
  })

  it('returns 422 for a non-image media item', async () => {
    const db = getCurrentTestDb()
    const docId = await seedMedia(db, SITE, { originalName: 'brochure.pdf', mimeType: 'application/pdf' })
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))

    await expect(
      (suggestFocalPointHandler as HandlerFn)(mkEditorEvent({ mediaId: docId })),
    ).rejects.toMatchObject({ statusCode: 422 })
  })

  it('returns the schema-validated focal point from the vision model', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockLoadImageBytesForAi.mockResolvedValueOnce({ data: new Uint8Array([1, 2, 3]), mediaType: 'image/jpeg' })
    mockGenerateObject.mockResolvedValueOnce({
      object: { x: 0.3, y: 0.4, reasoning: 'Face is in the upper-left third of the frame.' },
    })

    const result = await (suggestFocalPointHandler as HandlerFn)(mkEditorEvent({ mediaId })) as { x: number; y: number }

    expect(result.x).toBe(0.3)
    expect(result.y).toBe(0.4)
  })

  it('requests the "vision" quality tier, not "fast"', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockLoadImageBytesForAi.mockResolvedValueOnce({ data: new Uint8Array([1, 2, 3]), mediaType: 'image/jpeg' })
    mockGenerateObject.mockResolvedValueOnce({ object: { x: 0.5, y: 0.5, reasoning: 'Center.' } })

    await (suggestFocalPointHandler as HandlerFn)(mkEditorEvent({ mediaId }))

    expect(mockGetAiSdkModel).toHaveBeenCalledWith(expect.anything(), 'vision', expect.objectContaining({ userId: editorId }))
  })
})

// ---------------------------------------------------------------------------
// POST /api/v1/ai/generate-canvas — "Change this page" (instruction + content)
// ---------------------------------------------------------------------------

describe('POST /api/v1/ai/generate-canvas — changing a page', () => {
  const page = {
    type: 'canvas',
    blocks: [
      { id: 'hero-1', type: 'canvas-hero', props: { headline: 'Welcome', subtext: 'Coffee' } },
      { id: 'foot-1', type: 'canvas-footer', props: { copyright: 'Acme' } },
    ],
  }

  it('returns the changed page, a summary and the list of changes, without saving anything', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateObject.mockResolvedValueOnce({
      object: {
        summary: 'Shortened the heading.',
        operations: [
          { op: 'update', block: 'b1', after: '', type: '', props: [{ key: 'headline', value: 'Hi' }], children: [], note: 'Shorter' },
          { op: 'remove', block: 'b2', after: '', type: '', props: [], children: [], note: 'Footer gone' },
        ],
      },
    })
    const result = await (generateCanvasHandler as HandlerFn)(mkEditorEvent({ instruction: 'Shorter heading', content: page })) as {
      content: { blocks: { id: string; props: Record<string, unknown> }[] }
      summary: string
      changes: { kind: string; blockId: string }[]
      skipped: number
    }
    expect(result.content.blocks.map(b => b.id)).toEqual(['hero-1', 'foot-1'])
    expect(result.content.blocks[0]!.props).toEqual({ headline: 'Hi', subtext: 'Coffee' })
    expect(result.changes).toEqual([expect.objectContaining({ kind: 'updated', blockId: 'hero-1' })])
    // The footer can't be edited by AI, so its removal was refused.
    expect(result.skipped).toBe(1)
    expect(result.summary).toBe('Shortened the heading.')

    const [args] = mockGenerateObject.mock.calls.at(-1) as [{ system: string; prompt: string; schema: ZodType }]
    expect(args.prompt).toContain('b1 canvas-hero')
    expect(args.prompt).toContain('Shorter heading')
    expect(args.system).toMatch(/EDITING an existing page/)
    expect(nonBooleanAdditionalProperties(args.schema)).toEqual([])
  })

  it('still refuses a viewer', async () => {
    await expect(
      (generateCanvasHandler as HandlerFn)(mkViewerEvent({ instruction: 'Shorter heading', content: page })),
    ).rejects.toMatchObject({ statusCode: 403 })
  })
})

// ---------------------------------------------------------------------------
// POST /api/v1/ai/seo-suggest — several pages at once (SEO → Audit)
// ---------------------------------------------------------------------------

describe('POST /api/v1/ai/seo-suggest — several pages', () => {
  let ids: string[]
  beforeAll(async () => {
    const db = getCurrentTestDb()
    const typeId = await seedContentType(db, SITE, { slug: 'page', name: 'Pages', singularName: 'Page' })
    ids = [
      await seedContentItem(db, SITE, typeId, { slug: 'seo-a', title: 'About us', seoTitle: 'Old title' }),
      await seedContentItem(db, SITE, typeId, { slug: 'seo-b', title: 'Menu' }),
    ]
    await seedSite(db, { id: 'site-ai-other', domain: 'other-ai.localhost' })
    ids.push(await seedContentItem(db, 'site-ai-other', await seedContentType(db, 'site-ai-other', { slug: 'page', name: 'Pages', singularName: 'Page' }), { slug: 'x', title: 'Other site' }))
  })

  it('returns a suggestion per page of this site, with what each page has now, and saves nothing', async () => {
    mockGetAiSdkModel.mockResolvedValueOnce(Symbol('fake-model'))
    mockGenerateObject
      .mockResolvedValueOnce({ object: { title: 'New A', description: 'Desc A' } })
      .mockRejectedValueOnce(new Error('Model busy'))
    const { suggestions } = await (seoSuggestHandler as HandlerFn)(mkEditorEvent({ contentIds: ids })) as {
      suggestions: { id: string; current: { seoTitle: string }; seoTitle: string; error: string | null; version: number }[]
    }
    // The other site's page is never read.
    expect(suggestions.map(s => s.id).sort()).toEqual(ids.slice(0, 2).sort())
    const a = suggestions.find(s => s.id === ids[0])!
    expect(a).toMatchObject({ seoTitle: 'New A', current: { seoTitle: 'Old title' }, error: null })
    expect(typeof a.version).toBe('number')
    // One failure doesn't fail the batch.
    expect(suggestions.find(s => s.id === ids[1])!.error).toBeTruthy()

    const item = await getCurrentTestDb().query.contentItems.findFirst({ where: (t, { eq: e }) => e(t.id, ids[0]!) })
    expect(item!.seoTitle).toBe('Old title')
  })

  it('takes at most 5 pages per request', async () => {
    await expect(
      (seoSuggestHandler as HandlerFn)(mkEditorEvent({ contentIds: ['1', '2', '3', '4', '5', '6'] })),
    ).rejects.toThrow()
  })
})

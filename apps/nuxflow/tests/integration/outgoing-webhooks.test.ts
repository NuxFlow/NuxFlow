/**
 * Integration tests for outgoing webhooks (Zapier/Make style): CRUD API, SSRF validation,
 * HMAC-SHA256 signing, test ping, and fan-out from dispatchPluginHook.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole } from '../helpers/seed'
import { hmacSha256Hex } from '../../server/utils/webhook-crypto'
import type { OutgoingWebhookCreateResponse, OutgoingWebhooksResponse, OutgoingWebhookTestResult } from '../../shared/lib/webhook-types'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { mockSafeFetch } = vi.hoisted(() => ({ mockSafeFetch: vi.fn() }))
vi.mock('../../server/utils/ssrf', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, safeFetch: mockSafeFetch }
})

const { default: listHandler } = await import('../../server/api/v1/webhooks/index.get')
const { default: createHandler } = await import('../../server/api/v1/webhooks/index.post')
const { default: patchHandler } = await import('../../server/api/v1/webhooks/[id].patch')
const { default: deleteHandler } = await import('../../server/api/v1/webhooks/[id].delete')
const { default: testHandler } = await import('../../server/api/v1/webhooks/[id]/test.post')
const { dispatchPluginHook } = await import('../../server/utils/plugin-hooks')

type Handler = (e: H3Event) => Promise<unknown>

const SITE = 'site-webhooks-test'
let adminId: string
let editorId: string

function ev(userId: string, opts: { body?: unknown; params?: Record<string, string> } = {}) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: userId, name: 'U', email: 'u@webhooks.test' } },
    body: opts.body,
    params: opts.params,
  }) as unknown as H3Event
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'webhooks.test' })
  adminId = await seedUser(db, { name: 'Admin', email: 'admin@webhooks.test' })
  editorId = await seedUser(db, { name: 'Editor', email: 'editor@webhooks.test' })
  await seedRole(db, adminId, SITE, 'admin')
  await seedRole(db, editorId, SITE, 'editor')
})

afterAll(teardownTestDb)

beforeEach(() => {
  mockSafeFetch.mockReset()
})

describe('Outgoing webhooks API and dispatch', () => {
  it('requires admin role and rejects private/localhost URLs', async () => {
    await expect((listHandler as Handler)(ev(editorId))).rejects.toMatchObject({ statusCode: 403 })
    await expect((createHandler as Handler)(ev(adminId, {
      body: { name: 'Local', url: 'http://127.0.0.1:8080/hook', events: ['order.paid'] },
    }))).rejects.toMatchObject({ statusCode: 422 })
  })

  it('creates, lists without leaking secret, signs test pings, dispatches on plugin hooks, rotates secret, and deletes', async () => {
    const created = await (createHandler as Handler)(ev(adminId, {
      body: { name: 'Zapier Orders', url: 'https://hooks.zapier.com/hooks/catch/123/abc', events: ['order.paid', 'form.submitted'] },
    })) as OutgoingWebhookCreateResponse

    expect(created.secret).toMatch(/^whsec_[a-f0-9]{48}$/)
    expect(created.webhook.events).toEqual(['order.paid', 'form.submitted'])

    // List does not expose the raw secret
    const listed = await (listHandler as Handler)(ev(adminId)) as OutgoingWebhooksResponse
    expect(listed.webhooks).toHaveLength(1)
    expect(JSON.stringify(listed)).not.toContain(created.secret)

    // Test ping sends a valid HMAC-SHA256 signature
    mockSafeFetch.mockResolvedValueOnce(new Response('ok', { status: 200 }))
    const ping = await (testHandler as Handler)(ev(adminId, { params: { id: created.webhook.id } })) as OutgoingWebhookTestResult
    expect(ping).toEqual({ ok: true, status: 200, error: null })
    expect(mockSafeFetch).toHaveBeenCalledTimes(1)

    const [url, init] = mockSafeFetch.mock.calls[0]! as [string, RequestInit]
    expect(url).toBe('https://hooks.zapier.com/hooks/catch/123/abc')
    const headers = init.headers as Record<string, string>
    expect(headers['x-nuxflow-event']).toBe('webhook.test')
    const ts = headers['x-nuxflow-timestamp']!
    const expectedSig = `t=${ts},v1=${await hmacSha256Hex(created.secret, `${ts}.${String(init.body)}`)}`
    expect(headers['x-nuxflow-signature']).toBe(expectedSig)

    // dispatchPluginHook fans out subscribed events to enabled outgoing webhooks
    mockSafeFetch.mockResolvedValueOnce(new Response('ok', { status: 202 }))
    const count = await dispatchPluginHook(ev(adminId), SITE, 'order.paid', { orderId: 'ord-1', total: 42 })
    expect(count).toBe(1)
    expect(mockSafeFetch).toHaveBeenCalledTimes(2)
    const hookBody = JSON.parse(String((mockSafeFetch.mock.calls[1]![1] as RequestInit).body)) as { event: string; data: { orderId: string } }
    expect(hookBody.event).toBe('order.paid')
    expect(hookBody.data.orderId).toBe('ord-1')

    // Unsubscribed event does not trigger fetch
    const skipped = await dispatchPluginHook(ev(adminId), SITE, 'content.published', { id: 'p1' })
    expect(skipped).toBe(0)
    expect(mockSafeFetch).toHaveBeenCalledTimes(2)

    // Rotate secret + disable
    const patched = await (patchHandler as Handler)(ev(adminId, {
      params: { id: created.webhook.id },
      body: { enabled: false, rotateSecret: true },
    })) as { webhook: { enabled: boolean }; secret?: string }
    expect(patched.webhook.enabled).toBe(false)
    expect(patched.secret).toMatch(/^whsec_[a-f0-9]{48}$/)
    expect(patched.secret).not.toBe(created.secret)

    // Delete
    await (deleteHandler as Handler)(ev(adminId, { params: { id: created.webhook.id } }))
    const afterDelete = await (listHandler as Handler)(ev(adminId)) as OutgoingWebhooksResponse
    expect(afterDelete.webhooks).toEqual([])
  })
})

describe('delivery log and retry (QA GAP-022)', () => {
  it('retries a server error once with the same delivery id, not a 4xx, and lists recent deliveries', async () => {
    const created = await (createHandler as Handler)(ev(adminId, {
      body: { name: 'Retry hook', url: 'https://hooks.example.net/retry', events: ['order.paid'] },
    })) as OutgoingWebhookCreateResponse

    mockSafeFetch
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }))
    await dispatchPluginHook(ev(adminId), SITE, 'order.paid', { orderId: 'ord-r' })
    expect(mockSafeFetch).toHaveBeenCalledTimes(2)
    const ids = mockSafeFetch.mock.calls.map(c => ((c[1] as RequestInit).headers as Record<string, string>)['x-nuxflow-delivery'])
    expect(ids[0]).toBeTruthy()
    expect(ids[1]).toBe(ids[0])

    mockSafeFetch.mockResolvedValueOnce(new Response('bad', { status: 400 }))
    await dispatchPluginHook(ev(adminId), SITE, 'order.paid', { orderId: 'ord-b' })
    expect(mockSafeFetch).toHaveBeenCalledTimes(3)

    const listed = await (listHandler as Handler)(ev(adminId)) as OutgoingWebhooksResponse
    const hook = listed.webhooks.find(w => w.id === created.webhook.id)!
    expect(hook.recent).toHaveLength(2)
    expect(hook.recent[0]).toMatchObject({ event: 'order.paid', status: 400, attempts: 1 })
    expect(hook.recent[1]).toMatchObject({ event: 'order.paid', status: 200, error: null, attempts: 2, deliveryId: ids[0] })

    await (deleteHandler as Handler)(ev(adminId, { params: { id: created.webhook.id } }))
  }, 15_000)
})

describe('validateWebhookUrl (QA GAP-022)', () => {
  it("refuses the site's own address, with or without www", async () => {
    const { validateWebhookUrl } = await import('../../server/utils/outgoing-webhooks')
    expect(validateWebhookUrl('https://www.example.org/hook', ['example.org'])).toMatch(/own address/)
    expect(validateWebhookUrl('https://example.org/hook', ['Example.org'])).toMatch(/own address/)
    expect(validateWebhookUrl('https://hooks.zapier.com/x', ['example.org'])).toBeNull()
  })
})

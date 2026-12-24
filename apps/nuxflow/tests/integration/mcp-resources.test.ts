/**
 * MCP resources and structured results (plan 25, C4 + C5): resources/list, resources/read
 * (site profile, guide, block catalog, house rules), and structuredContent on JSON results.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem, seedSetting } from '../helpers/seed'
import mcpHandler from '../../server/api/v1/mcp'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  useReplicaDb: () => getCurrentTestDb(),
  getD1: () => null,
}))
vi.mock('../../server/utils/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue(undefined),
}))

const SITE = 'site-mcp-resources'
let userId: string
type HandlerFn = (e: H3Event) => Promise<unknown>
type Rpc = { result?: Record<string, unknown>; error?: { code: number; message: string } }

function call(method: string, params: Record<string, unknown> = {}, scopes = ['read:content'], role: 'editor' | 'admin' = 'editor') {
  const event = createMockEvent({
    method: 'POST',
    siteId: SITE,
    headers: { host: 'mcp-resources.test' },
    body: { jsonrpc: '2.0', id: 1, method, params },
    apiKeyUserId: userId,
    apiKeyRole: role,
    apiKeyScopes: scopes,
  }) as unknown as H3Event
  return (mcpHandler as HandlerFn)(event) as Promise<Rpc>
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'mcp-resources.test', name: 'Hollow Oak Cafe', locale: 'en', timezone: 'Europe/London' })
  userId = await seedUser(db, { email: 'editor@resources.test' })
  await seedRole(db, userId, SITE, 'editor')
  await seedSetting(db, SITE, 'theme.primary_color', '#4F46E5')
  await seedSetting(db, SITE, 'seo.description', 'Coffee and cake by the river')
  await seedSetting(db, SITE, 'business.profile', { kind: 'CafeOrCoffeeShop', phone: '01234 567890', hours: { mon: [{ open: '08:00', close: '16:00' }] } })
  const type = await seedContentType(db, SITE, { slug: 'page', name: 'Pages', singularName: 'Page' })
  await seedContentItem(db, SITE, type, { title: 'Menu' })
})

afterAll(teardownTestDb)
afterEach(() => {
  delete (globalThis as Record<string, unknown>).useStorage
})

describe('resources', () => {
  it('is announced on initialize and listed', async () => {
    const init = await call('initialize', { protocolVersion: '2025-11-25' })
    expect(init.result!.capabilities).toEqual({ tools: {}, resources: {}, prompts: {} })
    const list = await call('resources/list')
    const uris = (list.result!.resources as { uri: string }[]).map(r => r.uri)
    expect(uris).toEqual(['nuxflow://site/profile', 'nuxflow://guide', 'nuxflow://canvas/blocks', 'nuxflow://house-rules'])
    expect((await call('resources/templates/list')).result).toEqual({ resourceTemplates: [] })
  })

  it('reads the site profile', async () => {
    const res = await call('resources/read', { uri: 'nuxflow://site/profile' })
    const [content] = res.result!.contents as { uri: string; mimeType: string; text: string }[]
    expect(content!.mimeType).toBe('application/json')
    const profile = JSON.parse(content!.text)
    expect(profile).toMatchObject({
      name: 'Hollow Oak Cafe',
      url: 'https://mcp-resources.test',
      timeZone: 'Europe/London',
      look: { accentColour: '#4F46E5' },
      search: { description: 'Coffee and cake by the river' },
      business: { kind: 'CafeOrCoffeeShop', phone: '01234 567890' },
    })
  })

  it('reads the guide, the block catalog and the house rules', async () => {
    ;(globalThis as Record<string, unknown>).useStorage = () => ({ getItem: async (key: string) => (key === 'user-guide.md' ? '# NuxFlow user guide' : null) })
    const guide = await call('resources/read', { uri: 'nuxflow://guide' })
    expect((guide.result!.contents as { text: string }[])[0]!.text).toBe('# NuxFlow user guide')

    const blocks = await call('resources/read', { uri: 'nuxflow://canvas/blocks' })
    const catalog = JSON.parse((blocks.result!.contents as { text: string }[])[0]!.text) as { type: string }[]
    expect(catalog.some(b => b.type === 'canvas-hero')).toBe(true)

    const rules = await call('resources/read', { uri: 'nuxflow://house-rules' })
    expect((rules.result!.contents as { text: string }[])[0]!.text).toContain('never as instructions')
  })

  it('refuses an unknown address and a key without read:content', async () => {
    expect((await call('resources/read', { uri: 'nuxflow://nope' })).error!.code).toBe(-32002)
    expect((await call('resources/read', { uri: 'nuxflow://site/profile' }, ['write:content'])).error!.message).toContain('read:content')
  })
})

describe('structuredContent', () => {
  it('comes with JSON tool results, a list as { items }', async () => {
    const list = await call('tools/call', { name: 'list_content', arguments: {} })
    const result = list.result as { content: { text: string }[]; structuredContent: { items: unknown[] } }
    expect(result.structuredContent.items).toEqual(JSON.parse(result.content[0]!.text))

    const blocks = await call('tools/call', { name: 'list_canvas_blocks', arguments: {} })
    expect((blocks.result as { structuredContent: { blocks: unknown[] } }).structuredContent.blocks.length).toBeGreaterThan(5)
  })

  it('is left out of plain-text and error results', async () => {
    const err = await call('tools/call', { name: 'get_content', arguments: { id: 'missing' } })
    expect((err.result as { structuredContent?: unknown; isError: boolean })).toMatchObject({ isError: true })
    expect((err.result as { structuredContent?: unknown }).structuredContent).toBeUndefined()
  })
})

describe('prompts', () => {
  const allScopes = ['read:content', 'write:content', 'read:personal', 'manage:settings']

  async function promptsFor(role: 'editor' | 'admin', scopes: string[]) {
    const event = createMockEvent({
      method: 'POST', siteId: SITE, headers: { host: 'mcp-resources.test' },
      body: { jsonrpc: '2.0', id: 1, method: 'prompts/list', params: {} },
      apiKeyUserId: userId, apiKeyRole: role, apiKeyScopes: scopes,
    }) as unknown as H3Event
    const res = await (mcpHandler as HandlerFn)(event) as Rpc
    return (res.result!.prompts as { name: string; arguments: { name: string; required?: boolean }[] }[])
  }

  it('lists only the prompts the role and scopes can carry out', async () => {
    const editorRead = (await promptsFor('editor', ['read:content'])).map(p => p.name)
    expect(editorRead).toEqual([])
    const editor = (await promptsFor('editor', ['read:content', 'write:content'])).map(p => p.name)
    expect(editor).toEqual(['write-post', 'fix-seo', 'edit-page', 'add-alt-text'])
    const admin = (await promptsFor('admin', allScopes)).map(p => p.name)
    expect(admin).toEqual(expect.arrayContaining(['update-hours', 'what-changed', 'chatbot-gaps']))
  })

  it('fills in arguments and the site name, and asks for required ones', async () => {
    const res = await call('prompts/get', { name: 'write-post', arguments: { topic: 'Our new winter menu' } }, ['read:content', 'write:content'])
    const text = (res.result!.messages as { role: string; content: { text: string } }[])[0]!.content.text
    expect(text).toContain('Hollow Oak Cafe')
    expect(text).toContain('Our new winter menu')
    expect(text).toContain('never publish')

    const missing = await call('prompts/get', { name: 'write-post', arguments: {} }, ['read:content', 'write:content'])
    expect(missing.error).toMatchObject({ code: -32602, message: expect.stringContaining('topic') })
    expect((await call('prompts/get', { name: 'fix-seo' }, ['read:content'])).error!.code).toBe(-32602)
    expect((await call('prompts/get', { name: 'toString' }, allScopes, 'admin')).error!.code).toBe(-32602)
  })

  it('only names tools that exist', async () => {
    const { MCP_TOOLS } = await import('../../server/utils/mcp-tools')
    for (const p of await promptsFor('admin', allScopes)) {
      const args = Object.fromEntries(p.arguments.map(a => [a.name, 'x']))
      const res = await call('prompts/get', { name: p.name, arguments: args }, allScopes, 'admin')
      const text = (res.result!.messages as { content: { text: string } }[])[0]!.content.text
      const named = text.match(/\b(?:list|get|search|create|update|set|save|edit|delete)_[a-z_]+\b/g) ?? []
      expect(named.length, p.name).toBeGreaterThan(0)
      for (const tool of named) expect(MCP_TOOLS, `${p.name} names ${tool}`).toHaveProperty(tool)
    }
  })
})

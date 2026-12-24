/**
 * MCP tools for business details, chatbot knowledge and the SEO audit (plan 25, E1, E2, E5):
 * same checks and role floors as their admin screens, recorded as AI-assisted.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { auditLogs, chatConversations, chatKnowledge, chatMessages, siteSettings } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { callTool } = await import('../../server/utils/mcp-tools')
const { clearSettingsCache } = await import('../../server/utils/settings')

const SITE = 'site-mcp-assistant'
let adminId: string
let editorId: string

function ctx(role: 'admin' | 'editor' = 'admin') {
  const userId = role === 'admin' ? adminId : editorId
  const event = createMockEvent({ siteId: SITE, session: { user: { id: userId, name: role, email: `${role}@assistant.test` } } }) as unknown as H3Event
  event.context.apiKeyUserId = userId
  event.context.apiKeyRole = role
  event.context.apiKeyScopes = ['read:content', 'write:content', 'read:personal', 'manage:settings']
  return { event, db: getCurrentTestDb(), siteId: SITE, apiKeyUserId: userId, apiKeyRole: role }
}

const text = (r: { content: { text: string }[] }) => r.content[0]!.text
const json = (r: { content: { text: string }[] }) => JSON.parse(text(r))

async function storedBusiness() {
  const row = await getCurrentTestDb().query.siteSettings.findFirst({ where: and(eq(siteSettings.siteId, SITE), eq(siteSettings.key, 'business.profile')) })
  return row ? (typeof row.value === 'string' ? JSON.parse(row.value) : row.value) : null
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'mcp-assistant.test', locale: 'en' })
  adminId = await seedUser(db, { name: 'Admin', email: 'admin@assistant.test' })
  editorId = await seedUser(db, { name: 'Editor', email: 'editor@assistant.test' })
  await seedRole(db, adminId, SITE, 'admin')
  await seedRole(db, editorId, SITE, 'editor')
  await seedContentType(db, SITE, { slug: 'page', name: 'Pages', singularName: 'Page' })
})

afterAll(teardownTestDb)

describe('business details', () => {
  it('sets hours and a closed day, keeping the rest of the week', async () => {
    const first = await callTool('update_business_details', {
      kind: 'CafeOrCoffeeShop', phone: '01234 567890',
      hours: { mon: [{ open: '09:00', close: '17:00' }], tue: [{ open: '09:00', close: '17:00' }] },
      changeSummary: 'Opening hours from the owner',
    }, ctx())
    expect(first.isError).toBeFalsy()

    clearSettingsCache()
    const second = await callTool('update_business_details', {
      hours: { tue: [] },
      exceptions: [{ date: '2026-12-26', slots: [], note: 'Boxing Day' }],
    }, ctx())
    expect(second.isError).toBeFalsy()
    const stored = await storedBusiness()
    expect(stored.kind).toBe('CafeOrCoffeeShop')
    expect(stored.phone).toBe('01234 567890')
    expect(stored.hours.mon).toEqual([{ open: '09:00', close: '17:00' }])
    expect(stored.hours.tue).toEqual([])
    expect(stored.exceptions).toEqual([{ date: '2026-12-26', slots: [], note: 'Boxing Day' }])

    clearSettingsCache()
    const read = json(await callTool('get_business_details', {}, ctx('editor')))
    expect(read.business.exceptions[0].date).toBe('2026-12-26')
    expect(read.timeZone).toBeTruthy()

    const audit = await getCurrentTestDb().query.auditLogs.findFirst({ where: and(eq(auditLogs.siteId, SITE), eq(auditLogs.action, 'ai_assisted_update'), eq(auditLogs.resource, 'settings')) })
    expect(audit).toBeTruthy()
  })

  it('removes a special date, and refuses bad times with the reason', async () => {
    clearSettingsCache()
    await callTool('update_business_details', { removeExceptionDates: ['2026-12-26'] }, ctx())
    expect((await storedBusiness()).exceptions).toEqual([])

    clearSettingsCache()
    const bad = await callTool('update_business_details', { hours: { wed: [{ open: '9am', close: '5pm' }] } }, ctx())
    expect(bad.isError).toBe(true)
    expect(text(bad)).toContain('Times look like')
  })

  it('is admin only, like Settings → Business', async () => {
    const res = await callTool('update_business_details', { phone: '000' }, ctx('editor'))
    expect(res.isError).toBe(true)
  })
})

describe('chatbot knowledge', () => {
  it('adds an answer switched off, answers a question, then switches it on', async () => {
    const db = getCurrentTestDb()
    await db.insert(chatConversations).values({ id: 'conv-1', siteId: SITE, visitorTokenHash: 'x', messageCount: 1 })
    await db.insert(chatMessages).values([
      { id: '01A', siteId: SITE, conversationId: 'conv-1', role: 'user', text: 'Do you have parking?' },
      { id: '01B', siteId: SITE, conversationId: 'conv-1', role: 'assistant', text: 'I\'m not sure.', unanswered: true },
    ])

    const questions = json(await callTool('list_chatbot_questions', {}, ctx()))
    expect(questions.needAnswer).toEqual([expect.objectContaining({ messageId: '01B', question: 'Do you have parking?', reason: 'unanswered' })])

    const saved = await callTool('save_chatbot_knowledge', { title: 'Do you have parking?', body: 'Yes, free parking behind the shop.', answersQuestion: '01B' }, ctx())
    expect(saved.isError).toBeFalsy()
    expect(text(saved)).toContain('switched off')
    const id = text(saved).match(/entry (\S+)\./)![1]!
    expect((await db.query.chatKnowledge.findFirst({ where: eq(chatKnowledge.id, id) }))!.enabled).toBe(false)
    expect(json(await callTool('list_chatbot_questions', {}, ctx())).needAnswer).toEqual([])

    await callTool('save_chatbot_knowledge', { id, enabled: true }, ctx())
    const list = json(await callTool('list_chatbot_knowledge', {}, ctx()))
    expect(list.entries).toEqual([expect.objectContaining({ id, kind: 'faq', enabled: true, body: 'Yes, free parking behind the shop.' })])

    const audit = await db.query.auditLogs.findFirst({ where: and(eq(auditLogs.siteId, SITE), eq(auditLogs.action, 'ai_assisted_create'), eq(auditLogs.resource, 'chat_knowledge')) })
    expect(audit).toBeTruthy()

    expect((await callTool('delete_chatbot_knowledge', { id }, ctx())).isError).toBeFalsy()
    expect(json(await callTool('list_chatbot_knowledge', {}, ctx())).entries).toEqual([])
  })

  it('won\'t rewrite an uploaded document\'s text, and is admin only', async () => {
    await getCurrentTestDb().insert(chatKnowledge).values({ id: 'doc-1', siteId: SITE, kind: 'document', title: 'Menu', body: 'Soup', fileName: 'menu.pdf' })
    const res = await callTool('save_chatbot_knowledge', { id: 'doc-1', body: 'New text' }, ctx())
    expect(res.isError).toBe(true)
    expect((await callTool('save_chatbot_knowledge', { id: 'doc-1', title: 'Winter menu' }, ctx())).isError).toBeFalsy()
    expect((await callTool('list_chatbot_knowledge', {}, ctx('editor'))).isError).toBe(true)
  })

  it('needs the read:personal scope for visitors\' questions', async () => {
    const c = ctx()
    c.event.context.apiKeyScopes = ['read:content', 'write:content']
    const res = await callTool('list_chatbot_questions', {}, c)
    expect(res.isError).toBe(true)
    expect(text(res)).toContain('read:personal')
  })
})

describe('get_seo_audit', () => {
  it('lists pages with problems, filtered by issue', async () => {
    const db = getCurrentTestDb()
    const typeId = (await db.query.contentTypes.findFirst())!.id
    await seedContentItem(db, SITE, typeId, { title: 'No description', slug: 'no-description', status: 'published', content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Short.' }] }] } })

    const all = json(await callTool('get_seo_audit', {}, ctx('editor')))
    expect(all.summary.total).toBeGreaterThan(0)
    const page = all.pages.find((p: { path: string }) => p.path === '/no-description')
    expect(page.issues.some((i: { code: string }) => i.code === 'missing_description')).toBe(true)

    const only = json(await callTool('get_seo_audit', { issue: 'missing_description' }, ctx('editor')))
    expect(only.pages.every((p: { issues: { code: string }[] }) => p.issues.every(i => i.code === 'missing_description'))).toBe(true)
  })
})

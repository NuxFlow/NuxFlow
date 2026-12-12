import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { ulid } from 'ulid'
import { emailLog } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedRole, seedSite, seedUser } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { default: superEmailUsage } = await import('../../server/api/v1/admin/email-usage.get')
const { default: listInbox } = await import('../../server/api/v1/inbox/index.get')

type Handler = (e: H3Event) => Promise<unknown>
const SITE_A = 'site-email-log-a'
const SITE_B = 'site-email-log-b'
let superId: string
let adminA: string
let editorA: string

function ev(userId: string, siteId: string, query?: Record<string, string>) {
  return createMockEvent({
    siteId,
    session: { user: { id: userId, name: 'U', email: 'u@example.com' } },
    query,
  }) as unknown as H3Event
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE_A, domain: 'a.test', name: 'Site A' })
  await seedSite(db, { id: SITE_B, domain: 'b.test', name: 'Site B' })
  superId = await seedUser(db, { email: 'super@a.test' })
  adminA = await seedUser(db, { email: 'admin@a.test' })
  editorA = await seedUser(db, { email: 'editor@a.test' })
  await seedRole(db, superId, SITE_A, 'super_admin')
  await seedRole(db, adminA, SITE_A, 'admin')
  await seedRole(db, editorA, SITE_A, 'editor')

  await db.insert(emailLog).values([
    { id: ulid(), siteId: SITE_A, toAddress: 'alice@example.org', subject: 'Welcome Alice', category: 'auth', provider: 'resend', status: 'sent' },
    { id: ulid(), siteId: SITE_A, toAddress: 'bob@example.org', subject: 'Invoice #42', category: 'order', provider: 'resend', status: 'failed', error: 'Bounced' },
    { id: ulid(), siteId: SITE_B, toAddress: 'carol@other.org', subject: 'Other site mail', category: 'general', provider: 'cloudflare', status: 'sent' },
  ])
})

afterAll(teardownTestDb)

describe('email logs (super admin + site admin)', () => {
  it('filters Super Admin email log by status, site, and search term', async () => {
    const sentOnly = await (superEmailUsage as Handler)(ev(superId, SITE_A, { status: 'sent' })) as { logs: { status: string }[]; total: number }
    expect(sentOnly.total).toBe(2)
    expect(sentOnly.logs.every(l => l.status === 'sent')).toBe(true)

    const searched = await (superEmailUsage as Handler)(ev(superId, SITE_A, { q: 'invoice' })) as { logs: { subject: string }[]; total: number }
    expect(searched.total).toBe(1)
    expect(searched.logs[0]!.subject).toBe('Invoice #42')

    const siteB = await (superEmailUsage as Handler)(ev(superId, SITE_A, { siteId: SITE_B })) as { logs: { toAddress: string }[]; total: number }
    expect(siteB.total).toBe(1)
    expect(siteB.logs[0]!.toAddress).toBe('carol@other.org')
  })

  it('scopes site admin email log to the current site and requires admin role', async () => {
    await expect((listInbox as Handler)(ev(editorA, SITE_A, { mode: 'log' }))).rejects.toMatchObject({ statusCode: 403 })

    const res = await (listInbox as Handler)(ev(adminA, SITE_A, { mode: 'log' })) as { logs: { toAddress: string }[]; total: number }
    expect(res.total).toBe(2)
    expect(res.logs.map(l => l.toAddress).sort()).toEqual(['alice@example.org', 'bob@example.org'])

    const failedOnly = await (listInbox as Handler)(ev(adminA, SITE_A, { mode: 'log', status: 'failed' })) as { logs: { toAddress: string }[]; total: number }
    expect(failedOnly.total).toBe(1)
    expect(failedOnly.logs[0]!.toAddress).toBe('bob@example.org')
  })
})

describe('default From address (QA BUG-053)', () => {
  it('uses the site\'s stored domain, not the host the request arrived on', async () => {
    const { loadEmailConfig } = await import('../../server/utils/email')
    // A hosting billing webhook reaches the primary site's code on the accounts origin.
    const event = createMockEvent({ siteId: SITE_A, headers: { host: 'accounts.a.test' } }) as unknown as H3Event
    const config = await loadEmailConfig(event)
    expect(config.domain).toBe('a.test')
  })

  it('falls back to the request host when there is no site', async () => {
    const { loadEmailConfig } = await import('../../server/utils/email')
    const event = createMockEvent({ siteId: undefined, headers: { host: 'nosite.test' } }) as unknown as H3Event
    expect((await loadEmailConfig(event)).domain).toBe('nosite.test')
  })
})

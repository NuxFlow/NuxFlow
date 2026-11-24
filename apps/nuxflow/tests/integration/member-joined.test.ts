/**
 * A member joining on their own leaves an audit row on that site and an in-app notice for
 * its admins (not its editors).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { auditLogs, notifications } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedRole, seedSite, seedUser } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { recordMemberJoined } = await import('../../server/utils/member-joined')

const SITE = 'site-member-joined-01'
let adminId: string
let editorId: string
let memberId: string

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, domain: 'joined.localhost' })
  adminId = await seedUser(db, { email: 'admin@joined.test', name: 'Admin' })
  editorId = await seedUser(db, { email: 'editor@joined.test', name: 'Editor' })
  memberId = await seedUser(db, { email: 'new@joined.test', name: 'Nia New' })
  await seedRole(db, adminId, SITE, 'admin')
  await seedRole(db, editorId, SITE, 'editor')
  await seedRole(db, memberId, SITE, 'member')
})
afterAll(teardownTestDb)

describe('recordMemberJoined', () => {
  it('audits the join on the site and tells its admins', async () => {
    const event = createMockEvent({ headers: { host: 'accounts.localhost' } }) as unknown as H3Event
    recordMemberJoined(event, SITE, memberId, 'registration')
    const db = getCurrentTestDb()
    await vi.waitFor(async () => {
      const log = await db.query.auditLogs.findFirst({ where: and(eq(auditLogs.siteId, SITE), eq(auditLogs.resource, 'member'), eq(auditLogs.resourceId, memberId)) })
      expect(log).toMatchObject({ action: 'create', after: { how: 'registration' } })
      const notes = await db.query.notifications.findMany({ where: eq(notifications.type, 'members.joined') })
      expect(notes.map(n => n.userId)).toEqual([adminId])
      expect(notes[0]?.title).toBe('New member: Nia New')
    })
  })
})

/**
 * Migration 0009: a calendar linked before the busy calendar had its own setting moves out
 * of `appointments.settings` into `appointments.busy_calendar`, and running it twice is
 * harmless (migrations run one statement at a time, with no transaction).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import { and, eq, sql } from 'drizzle-orm'
import { siteSettings } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { seedSetting, seedSite } from '../helpers/seed'

const SITE = 'site-busy-mig'
const db = () => getCurrentTestDb()
const statements = readFileSync(new URL('../../../../packages/db/migrations/0009_appointments_busy_calendar.sql', import.meta.url), 'utf8')
  .split('--> statement-breakpoint').map(s => s.trim()).filter(Boolean)
const runMigration = async () => {
  for (const statement of statements) await db().run(sql.raw(statement))
}
const valueOf = async (key: string) => (await db().query.siteSettings.findFirst({ where: and(eq(siteSettings.siteId, SITE), eq(siteSettings.key, key)) }))?.value

beforeAll(async () => {
  await initTestDb()
  await seedSite(db(), { id: SITE, domain: 'busy-mig.localhost' })
  await seedSetting(db(), SITE, 'appointments.settings', {
    useOpeningHours: false,
    hours: { mon: [{ open: '09:00', close: '17:00' }] },
    busyCalendarUrl: 'https://calendar.test/me.ics',
    busyCalendarSyncedAt: '2026-12-01T10:00:00.000Z',
    importedBusy: [{ start: '2027-01-04T09:00:00.000Z', end: '2027-01-04T10:00:00.000Z' }],
  })
})
afterAll(teardownTestDb)

describe('migration 0009: appointments busy calendar', () => {
  it('moves the linked calendar into its own setting, twice over without harm', async () => {
    await runMigration()
    await runMigration()
    expect(await valueOf('appointments.busy_calendar')).toEqual({
      url: 'https://calendar.test/me.ics',
      syncedAt: '2026-12-01T10:00:00.000Z',
      error: null,
      busy: [{ start: '2027-01-04T09:00:00.000Z', end: '2027-01-04T10:00:00.000Z' }],
    })
    expect(await valueOf('appointments.settings')).toEqual({ useOpeningHours: false, hours: { mon: [{ open: '09:00', close: '17:00' }] } })
  })
})

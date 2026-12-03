import { and, asc, eq, inArray, isNotNull, lt, notInArray, or, sql } from 'drizzle-orm'
import { siteSettings, sites } from '@nuxflow/db/schema'
import { getFallbackEnv } from '../utils/cf-env'
import { useDb } from '../utils/db'
import { createSystemEvent } from '../utils/system-event'
import { BUSY_CALENDAR_KEY, syncBusyCalendar } from '../utils/appointment-busy-calendar'
import { IN_LIST_CHUNK } from '../utils/db-helpers'
import { chunk } from '../../shared/lib/array'
import type { ScheduledCloudflareContext } from './publish-scheduled'

/** Calendars refreshed per run, oldest first; the rest wait for the next hour. */
const BATCH = 60
/** Fetched at once. */
const CONCURRENCY = 6

/**
 * Hourly, across every site: re-reads each practitioner's linked calendar
 * (server/utils/appointment-busy-calendar.ts), so a meeting they add blocks its time without
 * anyone pressing Sync. Suspended and moving sites are skipped.
 */
export async function syncAppointmentBusyCalendars(cloudflare?: ScheduledCloudflareContext) {
  const db = useDb()
  const closed = db.select({ id: sites.id }).from(sites).where(or(eq(sites.status, 'suspended'), isNotNull(sites.moveState)))
  const due = await db.select({ siteId: siteSettings.siteId }).from(siteSettings).where(and(
    eq(siteSettings.key, BUSY_CALENDAR_KEY),
    isNotNull(siteSettings.value),
    // Synced in the last 50 minutes (by the button, or a run that overlapped): not yet.
    lt(siteSettings.updatedAt, sql`datetime('now', '-50 minutes')`),
    notInArray(siteSettings.siteId, closed),
  )).orderBy(asc(siteSettings.updatedAt)).limit(BATCH)
  if (due.length === 0) return { synced: 0, failed: 0 }

  const siteIds = due.map(r => r.siteId)
  const domainRows = (await Promise.all(chunk(siteIds, IN_LIST_CHUNK).map(ids =>
    db.query.sites.findMany({ where: inArray(sites.id, ids), columns: { id: true, domain: true } }),
  ))).flat()
  const domains = new Map(domainRows.map(s => [s.id, s.domain]))

  let synced = 0
  let failed = 0
  for (const group of chunk(siteIds, CONCURRENCY)) {
    await Promise.all(group.map(async (siteId) => {
      const domain = domains.get(siteId)
      if (!domain) return
      const event = createSystemEvent({ env: cloudflare?.env ?? getFallbackEnv(), ctx: cloudflare?.context, siteId, host: domain })
      try {
        const result = await syncBusyCalendar(event)
        if (result.ok) synced++
        else failed++
      }
      catch (err) {
        failed++
        console.error(`[appointment-busy-sync] Site ${siteId} failed:`, err)
      }
    }))
  }
  return { synced, failed }
}

import { getFallbackEnv } from '../utils/cf-env'
import { inArray } from 'drizzle-orm'
import { sites } from '@nuxflow/db/schema'
import { useDb } from '../utils/db'
import { createSystemEvent } from '../utils/system-event'
import { dueReminders, sendAppointmentReminder } from '../utils/appointments'
import { IN_LIST_CHUNK } from '../utils/db-helpers'
import { chunk } from '../../shared/lib/array'
import type { ScheduledCloudflareContext } from './publish-scheduled'

/** Hourly, across every site: reminders for one-to-one appointments, timed per site. */
export async function sendAppointmentReminders(cloudflare?: ScheduledCloudflareContext) {
  const db = useDb()
  const due = (await dueReminders(db)).slice(0, 75)
  if (due.length === 0) return { reminded: 0 }
  const siteIds = [...new Set(due.map(d => d.row.siteId))]
  const domainRows = (await Promise.all(chunk(siteIds, IN_LIST_CHUNK).map(ids =>
    db.query.sites.findMany({ where: inArray(sites.id, ids), columns: { id: true, domain: true } }),
  ))).flat()
  const domains = new Map(domainRows.map(s => [s.id, s.domain]))

  let reminded = 0
  for (const { row, kind } of due) {
    const domain = domains.get(row.siteId)
    if (!domain) continue
    const event = createSystemEvent({ env: cloudflare?.env ?? getFallbackEnv(), ctx: cloudflare?.context, siteId: row.siteId, host: domain })
    event.context.publicOrigin = `https://${domain}`
    try {
      if (await sendAppointmentReminder(event, row, kind)) reminded++
    }
    catch (err) {
      console.error(`[appointment-reminders] Reminder for ${row.id} failed:`, err)
    }
  }
  return { reminded }
}

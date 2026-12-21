import { getFallbackEnv } from '../utils/cf-env'
import { inArray } from 'drizzle-orm'
import { sites } from '@nuxflow/db/schema'
import { useDb } from '../utils/db'
import { createSystemEvent } from '../utils/system-event'
import { dueExpiredRequests, expireAppointmentRequest } from '../utils/appointments/team'
import { dueFollowUps, dueReminders, sendAppointmentFollowUp, sendAppointmentReminder } from '../utils/appointments/reminders'
import { IN_LIST_CHUNK } from '../utils/db-helpers'
import { chunk } from '../../shared/lib/array'
import type { ScheduledCloudflareContext } from './publish-scheduled'

/**
 * Hourly, across every site: reminders for one-to-one appointments, timed per site, the
 * thank-you afterwards where the site has it on, and requests nobody answered before they
 * started (cancelled and refunded).
 */
export async function sendAppointmentReminders(cloudflare?: ScheduledCloudflareContext) {
  const db = useDb()
  const [reminders, followUps, unanswered] = await Promise.all([dueReminders(db), dueFollowUps(db), dueExpiredRequests(db)])
  const due = reminders.slice(0, 75)
  const thanks = followUps.slice(0, 75)
  const lapsed = unanswered.slice(0, 50)
  if (due.length === 0 && thanks.length === 0 && lapsed.length === 0) return { reminded: 0, followedUp: 0, expired: 0 }
  const siteIds = [...new Set([...due.map(d => d.row.siteId), ...thanks.map(r => r.siteId), ...lapsed.map(r => r.siteId)])]
  const domainRows = (await Promise.all(chunk(siteIds, IN_LIST_CHUNK).map(ids =>
    db.query.sites.findMany({ where: inArray(sites.id, ids), columns: { id: true, domain: true } }),
  ))).flat()
  const domains = new Map(domainRows.map(s => [s.id, s.domain]))
  const eventFor = (siteId: string) => {
    const domain = domains.get(siteId)
    if (!domain) return null
    const event = createSystemEvent({ env: cloudflare?.env ?? getFallbackEnv(), ctx: cloudflare?.context, siteId, host: domain })
    event.context.publicOrigin = `https://${domain}`
    return event
  }

  let reminded = 0
  for (const { row, kind } of due) {
    const event = eventFor(row.siteId)
    if (!event) continue
    try {
      if (await sendAppointmentReminder(event, row, kind)) reminded++
    }
    catch (err) {
      console.error(`[appointment-reminders] Reminder for ${row.id} failed:`, err)
    }
  }
  let followedUp = 0
  for (const row of thanks) {
    const event = eventFor(row.siteId)
    if (!event) continue
    try {
      if (await sendAppointmentFollowUp(event, row)) followedUp++
    }
    catch (err) {
      console.error(`[appointment-reminders] Follow-up for ${row.id} failed:`, err)
    }
  }
  let expired = 0
  for (const row of lapsed) {
    const event = eventFor(row.siteId)
    if (!event) continue
    try {
      if (await expireAppointmentRequest(event, row)) expired++
    }
    catch (err) {
      console.error(`[appointment-reminders] Expiring request ${row.id} failed:`, err)
    }
  }
  return { reminded, followedUp, expired }
}

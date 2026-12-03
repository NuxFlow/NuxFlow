import { sql, type SQL, type SQLWrapper } from 'drizzle-orm'
import { DEFAULT_FIRST_REMINDER_HOURS, MAX_REMINDER_HOURS } from '../../shared/lib/booking-reminders'

export type ReminderKind = 'first' | 'second'

/** The furthest ahead any reminder can be due: lets the sweeps keep a plain range on the start. */
export function reminderWindowEnd(now: Date): string {
  return new Date(now.getTime() + MAX_REMINDER_HOURS * 3_600_000).toISOString()
}

/**
 * The SQL test for "this booking's first (or second) reminder is due now", shared by the event
 * and appointment sweeps (rules in shared/lib/booking-reminders.ts). `first`/`second` are the
 * stored hours (null first = the default, null second = none), already checked on save so a
 * second is always closer than the first. The caller adds status, the "not sent yet" column and
 * the start range.
 */
export function reminderDueSql(o: { kind: ReminderKind, startsAt: SQLWrapper, bookedAt: SQL, first: SQL, second: SQL, now: Date }): SQL {
  const nowIso = o.now.toISOString()
  const first = sql`coalesce(${o.first}, ${DEFAULT_FIRST_REMINDER_HOURS})`
  const second = sql`coalesce(${o.second}, 0)`
  const left = sql`((julianday(${o.startsAt}) - julianday(${nowIso})) * 24)`
  // Booked less than half the lead time before the start: the booking email did the job.
  const since = sql`((julianday(${o.startsAt}) - julianday(${o.bookedAt})) * 24)`
  if (o.kind === 'first') {
    return sql`(${first} > 0 and ${left} <= ${first} and (${second} = 0 or ${left} > ${second}) and ${since} > ${first} / 2.0)`
  }
  return sql`(${second} > 0 and ${left} <= ${second} and ${since} > ${second} / 2.0)`
}

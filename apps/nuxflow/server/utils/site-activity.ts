import type { H3Event } from 'h3'
import { and, eq, isNull, lt, or } from 'drizzle-orm'
import { userSiteRoles } from '@nuxflow/db/schema'
import { useDb } from './db'
import { waitUntil } from './cf-env'
import { createIsolateCache } from './isolate-cache'
import { utcDay } from './utc-day'

// (user, site, UTC day) already written by this isolate.
const touchedToday = createIsolateCache<true>(86_400_000)

/**
 * Records that someone used a site signed in (`user_site_roles.last_seen_at`): Admin →
 * Users shows it as "Last active", and it tells an accepted member from an invitation
 * nobody used (sessions alone can't — they're deleted on sign-out and when they expire).
 * At most one write per person, site and day in each isolate, and that write only changes
 * a row last stamped on an earlier day. Never while a super admin is impersonating. Runs
 * in the background and never throws.
 */
export function touchSiteActivity(event: H3Event, userId: string, siteId: string): void {
  if (event.context.impersonatedBy) return
  const day = utcDay()
  const key = `${userId}:${siteId}:${day}`
  if (touchedToday.get(key)) return
  touchedToday.set(key, true)
  waitUntil(event, useDb(event).update(userSiteRoles)
    .set({ lastSeenAt: new Date().toISOString() })
    .where(and(
      eq(userSiteRoles.userId, userId),
      eq(userSiteRoles.siteId, siteId),
      or(isNull(userSiteRoles.lastSeenAt), lt(userSiteRoles.lastSeenAt, day)),
    ))
    .then(() => undefined)
    .catch(err => console.error('[site-activity] Recording last active failed:', err)))
}

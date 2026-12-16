import { useRuntimeConfig } from 'nitropack/runtime'
import type { H3Event } from 'h3'
import { asc, count, desc, eq, sql } from 'drizzle-orm'
import { platformSettings, siteDomains, sites } from '@nuxflow/db/schema'
import { useDb, type Db } from './db'
import { getD1SizeStats } from './d1-stats'
import { queryLocalEmailUsage, type LocalEmailUsageQuery, type LocalEmailUsageResult } from './email-usage'
import type { D1SizeStats } from '../../shared/lib/super-admin-types'
import { getDataJurisdiction, getPoolId, isMemberPool, POOL_PLATFORM_SETTINGS, storePlatformSettings } from './control-plane'
import { isServedCopy } from './move-state'
import { clearAiDailyCapCache, platformAiCreditsToday } from './ai-allowance'
import { clearAnalyticsCache } from './analytics'
import { clearPlatformTurnstileCache } from './turnstile'
import type { PoolSite, PoolStatus } from '../../shared/lib/pool-types'

/**
 * What a member pool answers when its control plane asks — over the private
 * `NuxflowPoolAdmin` RPC entrypoint (server/pool-host/entrypoint.ts), reached only through
 * the control plane's service binding, never from the internet.
 *
 * The control plane and a pool often run different releases for days (release rings), so
 * every call carries POOL_PROTOCOL and each side accepts the other one version ahead or
 * behind. Changing a shape: add fields as optional and bump the protocol; only rely on
 * them once every pool runs the new release.
 */
// 2: prepareSiteDeletion; deleteSite returns leftoverDomains and the site's people.
// 3: sendSetPasswordEmail takes optional `invite` details (inviter, role, decline link).
export const POOL_PROTOCOL = 3

export class PoolProtocolError extends Error {}

export function assertCompatibleProtocol(theirs: unknown): void {
  if (typeof theirs !== 'number' || Math.abs(theirs - POOL_PROTOCOL) > 1) {
    throw new PoolProtocolError(`Incompatible pool protocol ${String(theirs)} (this side speaks ${POOL_PROTOCOL}). Deploy the same release to both.`)
  }
}

export type { PoolSite, PoolStatus } from '../../shared/lib/pool-types'

export async function poolStatus(db: Db): Promise<PoolStatus> {
  const config = useRuntimeConfig()
  const [[siteRow], [settingsRow], lastMigration, aiCreditsToday] = await Promise.all([
    db.select({ n: count() }).from(sites),
    db.select({ at: platformSettings.updatedAt }).from(platformSettings).where(eq(platformSettings.key, RECEIVED_AT_KEY)),
    newestMigration(db),
    isMemberPool() ? platformAiCreditsToday(db, null).catch(() => 0) : Promise.resolve(0),
  ])
  return {
    protocol: POOL_PROTOCOL,
    poolId: getPoolId(),
    commit: config.buildCommit ? String(config.buildCommit) : null,
    release: config.buildRelease ? String(config.buildRelease) : null,
    siteCount: siteRow?.n ?? 0,
    lastMigration,
    settingsReceivedAt: settingsRow?.at ?? null,
    aiCreditsToday,
    jurisdiction: getDataJurisdiction(),
  }
}

async function newestMigration(db: Db): Promise<string | null> {
  try {
    const rows = await db.all<{ filename: string }>(sql`SELECT filename FROM _nuxflow_migrations ORDER BY filename DESC LIMIT 1`)
    return rows[0]?.filename ?? null
  } catch {
    return null // not migrated yet
  }
}

export async function poolSites(db: Db): Promise<PoolSite[]> {
  const [rows, extra] = await Promise.all([
    db.select({ id: sites.id, name: sites.name, domain: sites.domain, status: sites.status, createdAt: sites.createdAt, hostingPlanId: sites.hostingPlanId, locale: sites.locale, timezone: sites.timezone, operatorNotes: sites.operatorNotes, moveState: sites.moveState })
      .from(sites)
      .orderBy(desc(sites.isPrimary), asc(sites.createdAt)),
    db.select({ siteId: siteDomains.siteId, hostname: siteDomains.hostname }).from(siteDomains),
  ])
  // A copy being written by a move, or left behind by one, isn't this pool's site (site-move.ts).
  return rows.filter(site => isServedCopy(site.moveState)).map(({ moveState, ...site }) => ({
    ...site,
    locale: site.locale ?? undefined,
    timezone: site.timezone ?? undefined,
    operatorNotes: site.operatorNotes ?? null,
    aliases: extra.filter(d => d.siteId === site.id).map(d => d.hostname),
    moving: moveState === 'outgoing',
  }))
}

const RECEIVED_AT_KEY = '_received_at'

export interface PushedSettings {
  protocol: number
  /** Every platform setting (null = unset), so one that was removed is removed here too. */
  settings: Record<string, string | null>
}

/** Stores the platform settings the control plane sent. Only a member pool accepts them. */
export async function receivePlatformSettings(db: Db, payload: PushedSettings): Promise<{ stored: number }> {
  if (!isMemberPool()) throw new Error('Only a member pool takes platform settings from a control plane.')
  assertCompatibleProtocol(payload?.protocol)
  const settings = payload.settings ?? {}
  // Keys a newer control plane knows but this pool doesn't are skipped, not refused.
  const known = Object.fromEntries(Object.entries(settings).filter(([key]) => Object.hasOwn(POOL_PLATFORM_SETTINGS, key)))
  await storePlatformSettings(db, known)
  // When settings last arrived, even if all of them were empty. Not a platform setting:
  // getPlatformSetting() can't read it.
  await db.insert(platformSettings).values({ key: RECEIVED_AT_KEY, value: null })
    .onConflictDoUpdate({ target: platformSettings.key, set: { updatedAt: sql`(datetime('now'))` } })
  clearAiDailyCapCache()
  clearAnalyticsCache()
  clearPlatformTurnstileCache()
  return { stored: Object.values(known).filter(v => v !== null && v !== '').length }
}

/** Database size stats for this member pool's D1 instance. */
export async function poolDbStats(event: H3Event, input: { protocol: number }): Promise<D1SizeStats> {
  assertCompatibleProtocol(input?.protocol)
  return getD1SizeStats(event)
}

/** Outbound email usage & logs for this member pool's D1 instance. */
export async function poolEmailUsage(event: H3Event, input: { protocol: number } & LocalEmailUsageQuery): Promise<LocalEmailUsageResult> {
  assertCompatibleProtocol(input?.protocol)
  return queryLocalEmailUsage(useDb(event), input)
}

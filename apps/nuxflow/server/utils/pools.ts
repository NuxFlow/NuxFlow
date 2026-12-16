import { useRuntimeConfig } from 'nitropack/runtime'
import type { H3Event } from 'h3'
import { and, count, eq, isNull, sql } from 'drizzle-orm'
import { hostingPlans, siteSettings, sites } from '@nuxflow/db/schema'
import { useDb, type Db } from './db'
import { saveSetting } from './settings'
import { getDataJurisdiction, getPlatformSetting, POOL_PLATFORM_SETTINGS, type PlatformSettingKey } from './control-plane'
import { POOL_PROTOCOL, assertCompatibleProtocol, type PoolSite, type PoolStatus, type PushedSettings } from './pool-admin'
import { errorMessage } from './errors'
import { poolBindingName } from '../../shared/lib/pool-id'
import type { PoolSignInUser } from './pool-sign-in'
import type { PoolAccountsSite } from './accounts-sites'
import type { AccountSiteListing } from '../../shared/lib/accounts-types'
import type { UserData } from './account-data'
import type { HostingPlanRow, NewPoolSite, PoolPrepareResult, SiteSummary } from './pool-sites'
import type { SitePeople } from './site-deletion'
import type { MonthlySiteUsage } from './usage-report'
import type { D1SizeStats, SiteUsageSeries } from '../../shared/lib/super-admin-types'
import type { LocalEmailUsageQuery, LocalEmailUsageResult } from './email-usage'
import type { SiteChanges } from './site-admin'
import type { AccountProvisioningStatus } from './user-provisioning'
import type { DomainOp, DomainOpResult, PendingDomain } from './hosting-domains'
import type { MoveOp } from './site-move'
import { withTimeout } from './timeout'
import { getCfEnv } from './cf-env'
import { parseDataJurisdiction, type DataLocations } from '../../shared/lib/data-location'
import type { ControlPlaneSummary, PoolCapacityRule, PoolPushResult, PoolReport } from '../../shared/lib/pool-types'

/**
 * The control plane's view of its member pools (control-plane.ts). A pool is connected by
 * adding a service binding to the control plane's wrangler config, named after the pool —
 * `pnpm pool:create` prints it:
 *
 *   [[services]]
 *   binding = "POOL_CLIENTX"
 *   service = "nuxflow-pool-clientx"
 *   entrypoint = "NuxflowPoolAdmin"
 *
 * The bindings are the list of pools: nothing else needs registering, and a pool can't be
 * "known" without the control plane being able to reach it. Calls go to the pool's private
 * admin entrypoint (pool-admin.ts), never over the internet.
 */

export const POOL_BINDING_RE = /^POOL_[A-Z0-9_]+$/

export interface PoolAdminStub {
  status(): Promise<PoolStatus>
  listSites(): Promise<PoolSite[]>
  pushPlatformSettings(payload: PushedSettings): Promise<{ stored: number }>
  // Sign-in across pools (accounts-sites.ts): what the accounts origin shows and does for a pool's site.
  siteForAccounts(input: { protocol: number; siteId: string; userId: string | null; isSuper?: boolean }): Promise<PoolAccountsSite | null>
  joinSite(input: { protocol: number; siteId: string; user: PoolSignInUser; platformOperator: boolean }): Promise<{ joined: boolean }>
  userSites(input: { protocol: number; userId: string }): Promise<AccountSiteListing[]>
  // Account-wide actions (account-data.ts): deleting an account, downloading its data.
  accountDeletionCheck(input: { protocol: number; userId: string }): Promise<{ soleAdminDomains: string[] }>
  deleteAccount(input: { protocol: number; userId: string; userEmail?: string | null }): Promise<{ deleted: boolean }>
  exportUserData(input: { protocol: number; userId: string; userEmail?: string | null }): Promise<UserData>
  // Super Admin → Sites for a pool's sites, and the plans their limits come from (pool-sites.ts).
  createSite(input: { protocol: number; site: NewPoolSite; owner: PoolSignInUser; ownerStatus: AccountProvisioningStatus; actorUserId: string | null }): Promise<{ created: boolean; pending: boolean }>
  updateSite(input: { protocol: number; siteId: string; changes: SiteChanges; actorUserId: string | null; quiet?: boolean }): Promise<{ updated: boolean }>
  transferSiteOwner?(input: { protocol: number; siteId: string; newOwner: PoolSignInUser; previousOwnerId?: string | null; removePreviousOwner?: boolean }): Promise<{ transferred: boolean }>
  getSite(input: { protocol: number; siteId: string }): Promise<SiteSummary | null>
  // Super Admin → Usage (usage-report.ts).
  monthlyUsage(input: { protocol: number; month: string }): Promise<{ from: string; to: string; sites: Omit<MonthlySiteUsage, 'poolId'>[] }>
  siteUsage(input: { protocol: number; siteId: string; days: number }): Promise<SiteUsageSeries | null>
  /** Protocol 2+. Older pools don't have it. */
  prepareSiteDeletion(input: { protocol: number; siteId: string }): Promise<PoolPrepareResult>
  /** `leftoverDomains` and `people` from protocol 2. */
  deleteSite(input: { protocol: number; siteId: string; actorUserId: string | null }): Promise<{ deleted: boolean; failedMediaDeletes: string[]; leftoverDomains?: string[]; people?: SitePeople }>
  // Before the control plane deletes a deleted site's accounts (site-deletion.ts): who still belongs to a site here.
  usersInUse(input: { protocol: number; userIds: string[] }): Promise<{ inUse: string[] }>
  setPlans(input: { protocol: number; plans: HostingPlanRow[] }): Promise<{ stored: number }>
  // Mail for a pool's sites, which Email Routing delivers to the control plane (inbound-email.ts).
  inboundRecipient(input: { protocol: number; to: string }): Promise<{ forwardTo: string | null } | null>
  receiveEmail(input: { protocol: number; from: string; to: string; authResults: string | null; raw: ArrayBuffer }): Promise<{ refused: string | null }>
  // Customers' own domains on a pool's site: Cloudflare is called here, the rows live there (hosting-domains.ts).
  siteDomains(input: { protocol: number; siteId: string; op: DomainOp }): Promise<DomainOpResult>
  pendingDomains(input: { protocol: number; limit: number }): Promise<PendingDomain[]>
  // Moving a site between pools (site-move.ts); the answer's shape depends on the operation.
  siteMove(input: { protocol: number; siteId: string; op: MoveOp }): Promise<unknown>
  // Super Admin → Database & Email log across pools.
  dbStats?(input: { protocol: number }): Promise<D1SizeStats>
  emailUsage?(input: { protocol: number } & LocalEmailUsageQuery): Promise<LocalEmailUsageResult>
}

/** The admin stub of the pool with this id, if this Worker has a binding to it. */
export function poolAdminStub(event: H3Event, poolId: string): PoolAdminStub | null {
  return poolBindings(event).find(p => p.binding === poolBindingName(poolId))?.stub ?? null
}

// A pool that doesn't answer must not hang the Pools page or a settings save.
const CALL_TIMEOUT_MS = 10_000

/** Pool calls must not hang a page: rejects after 10 s, or `timeoutMs` for one known to take longer. */
export function callPool<T>(promise: Promise<T>, what: string, timeoutMs = CALL_TIMEOUT_MS): Promise<T> {
  return withTimeout(promise, timeoutMs, `${what} didn't answer within ${timeoutMs / 1000} s`)
}

/** Every pool binding on this Worker, in name order. */
export function poolBindings(event: H3Event): { binding: string; stub: PoolAdminStub }[] {
  const env: Record<string, unknown> = getCfEnv(event) ?? {}
  return Object.keys(env)
    .filter(name => POOL_BINDING_RE.test(name) && env[name] != null && typeof env[name] === 'object')
    .sort()
    .map(binding => ({ binding, stub: env[binding] as PoolAdminStub }))
}

export type { PoolReport } from '../../shared/lib/pool-types'

export async function describePools(event: H3Event): Promise<PoolReport[]> {
  return Promise.all(poolBindings(event).map(async ({ binding, stub }): Promise<PoolReport> => {
    try {
      const [status, sites] = await Promise.all([
        callPool(stub.status(), binding),
        callPool(stub.listSites(), binding),
      ])
      assertCompatibleProtocol(status?.protocol)
      if (!status.poolId) return { binding, status, sites, error: `${binding} points at a Worker that isn't a member pool (no NUXT_POOL_ID).` }
      return { binding, status, sites, error: null }
    } catch (err) {
      return { binding, status: null, sites: [], error: errorMessage(err, `Couldn't reach ${binding}`) }
    }
  }))
}

/** This Worker's own line on the Pools page. */
export async function controlPlaneSummary(db: Db): Promise<ControlPlaneSummary> {
  const config = useRuntimeConfig()
  const [[row], [customers], [plans]] = await Promise.all([
    db.select({ n: count() }).from(sites),
    // Sites other than the operator's own that still share this Worker with sign-in and
    // billing (Super Admin → Pools suggests moving them into a pool; docs/pools.md).
    db.select({ n: count() }).from(sites).where(sql`${sites.isPrimary} = 0 and coalesce(${sites.moveState}, '') not in ('incoming', 'moved')`),
    db.select({ n: count() }).from(hostingPlans).where(isNull(hostingPlans.defaultPoolId)),
  ])
  return {
    commit: config.buildCommit ? String(config.buildCommit) : null,
    release: config.buildRelease ? String(config.buildRelease) : null,
    siteCount: row?.n ?? 0,
    customerSites: customers?.n ?? 0,
    plansWithoutPool: plans?.n ?? 0,
    jurisdiction: getDataJurisdiction(),
  }
}

/**
 * Where this Worker and every pool store their data. A pool that can't be reached is left
 * out, so nobody reads "not in the EU" into a pool that only timed out.
 */
export async function dataLocations(event: H3Event): Promise<DataLocations> {
  const pools: DataLocations['pools'] = {}
  await Promise.all(poolBindings(event).map(async ({ binding, stub }) => {
    try {
      const status = await callPool(stub.status(), binding)
      if (status.poolId) pools[status.poolId] = parseDataJurisdiction(status.jurisdiction)
    } catch (err) {
      console.error(`[pools] Asking ${binding} where its data is stored failed:`, errorMessage(err, 'no answer'))
    }
  }))
  return { controlPlane: getDataJurisdiction(), pools }
}

/** Every platform setting as the control plane has it, for sending to pools. */
export async function collectPlatformSettings(db: Db): Promise<Record<string, string | null>> {
  const keys = Object.keys(POOL_PLATFORM_SETTINGS) as PlatformSettingKey[]
  const values = await Promise.all(keys.map(key => getPlatformSetting(db, key)))
  return Object.fromEntries(keys.map((key, i) => [key, values[i] ?? null]))
}

export type { PoolPushResult } from '../../shared/lib/pool-types'

/**
 * Sends the platform settings to every pool. Called when Super Admin → Platform saves, and
 * from the Pools page (e.g. after connecting a new pool). Never throws: one unreachable
 * pool doesn't stop the others, and the results say which failed.
 */
export async function pushSettingsToPools(event: H3Event): Promise<PoolPushResult[]> {
  const bindings = poolBindings(event)
  if (!bindings.length) return []
  const payload: PushedSettings = { protocol: POOL_PROTOCOL, settings: await collectPlatformSettings(useDb(event)) }
  return Promise.all(bindings.map(async ({ binding, stub }): Promise<PoolPushResult> => {
    try {
      await callPool(stub.pushPlatformSettings(payload), binding)
      return { binding, ok: true, error: null }
    } catch (err) {
      const error = errorMessage(err, `Couldn't reach ${binding}`)
      console.error(`[pools] Sending platform settings to ${binding} failed:`, error)
      return { binding, ok: false, error }
    }
  }))
}

/**
 * Orders release names (`ring1-2026-10-22`, `ring2-2026-10-24-2`, from the release
 * scripts) by date and same-day number, ignoring the ring. Anything else sorts first.
 */
export function releaseSortKey(release: string | null): string {
  const m = /-(\d{4}-\d{2}-\d{2})(?:-(\d+))?$/.exec(release ?? '')
  return m ? `${m[1]}-${String(m[2] ?? 1).padStart(4, '0')}` : ''
}

export const POOL_CAPACITY_SETTING_KEY = 'platform.pool_capacity'

export async function getPoolCapacityConfig(db: Db): Promise<Record<string, PoolCapacityRule>> {
  const [row] = await db.select({ value: siteSettings.value })
    .from(siteSettings)
    .innerJoin(sites, eq(sites.id, siteSettings.siteId))
    .where(and(eq(sites.isPrimary, true), eq(siteSettings.key, POOL_CAPACITY_SETTING_KEY)))
    .limit(1)
  if (!row?.value || typeof row.value !== 'object' || Array.isArray(row.value)) return {}
  return row.value as Record<string, PoolCapacityRule>
}

export async function setPoolCapacityConfig(event: H3Event, config: Record<string, PoolCapacityRule>): Promise<void> {
  await saveSetting(event, POOL_CAPACITY_SETTING_KEY, config)
}

/**
 * Picks a reachable, non-draining pool with spare capacity for a new site, preferring `preferredPoolId`.
 * Returns `null` if no pool is preferred/available (caller handles fallback to control plane).
 */
export async function pickAvailablePool(event: H3Event, preferredPoolId: string | null): Promise<{ poolId: string | null; reason?: string }> {
  if (!preferredPoolId) return { poolId: null }
  const db = useDb(event)
  const capacity = await getPoolCapacityConfig(db)

  const checkPool = async (poolId: string): Promise<'ok' | 'missing' | 'draining' | 'full'> => {
    const stub = poolAdminStub(event, poolId)
    if (!stub) return 'missing'
    const rule = capacity[poolId]
    if (rule?.draining) return 'draining'
    try {
      const status = await callPool(stub.status(), poolId)
      if (rule?.maxSites != null && status.siteCount >= rule.maxSites) return 'full'
      return 'ok'
    } catch {
      return 'missing'
    }
  }

  const preferredState = await checkPool(preferredPoolId)
  if (preferredState === 'ok') return { poolId: preferredPoolId }

  // Fall back to any other healthy, non-draining pool with capacity
  const reports = await describePools(event)
  for (const r of reports) {
    const pid = r.status?.poolId
    if (!pid || pid === preferredPoolId || r.error) continue
    const rule = capacity[pid]
    if (rule?.draining) continue
    if (rule?.maxSites != null && r.status!.siteCount >= rule.maxSites) continue
    return { poolId: pid, reason: `Preferred pool "${preferredPoolId}" was ${preferredState}; placed in "${pid}" instead.` }
  }

  return { poolId: null, reason: `Preferred pool "${preferredPoolId}" was ${preferredState} and no other pool has capacity.` }
}

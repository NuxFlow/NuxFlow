import type { H3Event } from 'h3'
import { and, gte, inArray, ne, sql } from 'drizzle-orm'
import { siteUsageDaily } from '@nuxflow/db/schema'
import { useDb, type Db } from './db'
import { createIsolateCache } from './isolate-cache'
import { isHostingPlatform } from './hosting-platform'
import { checkPlanLimit, getSitePlan, planIncludes, planLimitMessage, type PlanCheck } from './hosting-plans'
import { countUsage, pendingUsage } from './usage'
import { getPrimarySite, isPrimarySite } from './site-info'
import { getPlatformSetting } from './control-plane'
import { utcDay } from './utc-day'
import { forbidden } from './response'

/**
 * AI the platform pays for, and how much of it a site may use.
 *
 * Two kinds of AI call exist on a hosting platform:
 * - **Platform-paid** — the Workers AI binding (billed to the operator's Cloudflare account)
 *   or, on the primary site only, an AI key from the deployment's env vars. These are
 *   counted as **AI credits** (`ai_credits` in site_usage_daily) and limited by the site's
 *   hosting plan ("AI credits a month") and by the platform-wide daily cap below.
 * - **Site-paid** — the site's own API key from Settings → AI. It costs the operator
 *   nothing, so it's never counted against the plan or the cap, and never refused by them.
 *
 * Every call of either kind still counts once in `ai_calls`, for Super Admin → Usage.
 *
 * Platform-paid calls are split by who set them off. The site's team (writing tools, page
 * generation) uses `ai_credits` and the plan's "AI credits a month". Visitors, incoming
 * mail and plugins (Listen to this article, spam checks on comments and forms, inbox
 * sorting, smart search, plugin AI — plugin routes are public) use `ai_visitor_credits` and the plan's "Visitor AI credits a month" — so
 * a bot hammering a public feature can only pause those features, never the team's tools.
 * Both count towards the platform-wide daily cap.
 *
 * Credits are weighted so the allowance follows the real bill rather than the number of
 * clicks: a page generation on the big model costs far more than a grammar check. The
 * weights are relative, not a price — see AI_CREDITS.
 */

export type AiPayer = 'platform' | 'site'

/**
 * Who set the call off: the site's own team, the public (visitors, incoming mail), or the
 * website chatbot — which visitors drive too, but has its own allowance because it uses far
 * more than anything else, and must never pause spam checks when it's busy.
 */
export type AiTrigger = 'team' | 'visitor' | 'chat'

const CREDIT_METRIC = { team: 'ai_credits', visitor: 'ai_visitor_credits', chat: 'ai_chat_credits' } as const
const PLAN_KEY = { team: 'ai', visitor: 'visitor_ai', chat: 'chat_ai' } as const
const PLATFORM_CREDIT_METRICS = [CREDIT_METRIC.team, CREDIT_METRIC.visitor, CREDIT_METRIC.chat]

/**
 * Credit weights. 1 credit ≈ 1,000 tokens (prompt + answer) on the fast text model. The
 * heavy model (Workers AI 'smart'/'vision' — qwen3.8-27b) costs roughly 5× the fast one
 * per token on Cloudflare's price list, so its tokens count 5×. Image generation,
 * transcription and speech have no tokens, so each is a flat or per-character amount
 * pitched at a similar cost. Every call is at least 1 credit.
 */
export const AI_CREDITS = {
  tokensPerCredit: 1000,
  heavyModelMultiplier: 5,
  image: 10,
  transcription: 2,
  speechCharsPerCredit: 1000,
  /** One embedding (semantic search index or query) — tiny next to a generation. */
  embedding: 1,
  /** Pieces of page text the chatbot learns per credit (its index — chatbot-index.ts). */
  chatChunksPerCredit: 10,
} as const

export function textCredits(totalTokens: number | undefined, heavy: boolean): number {
  const tokens = Number.isFinite(totalTokens) && totalTokens! > 0 ? totalTokens! : 0
  const weighted = (tokens / AI_CREDITS.tokensPerCredit) * (heavy ? AI_CREDITS.heavyModelMultiplier : 1)
  return Math.max(1, Math.ceil(weighted))
}

export function speechCredits(chars: number): number {
  return Math.max(1, Math.ceil(chars / AI_CREDITS.speechCharsPerCredit))
}

// ── Platform-wide daily cap ────────────────────────────────────────────────────────────

/**
 * Most AI credits the hosted sites in THIS Worker may use in one UTC day — a safety brake so a
 * plan left without an AI limit can't run up the operator's Workers AI bill overnight. The
 * count is per Worker: the control plane and each member pool count their own sites against
 * the same number (adding up every pool on each AI call would cost an RPC per pool), so the
 * real platform-wide ceiling is the cap × the number of Workers — the Platform page says so. Stored on the primary site, server-managed (only
 * `PUT /api/v1/admin/platform` writes it). Unset = no cap. The primary site itself is
 * never braked: it's the operator's own.
 */
export const AI_DAILY_CAP_SETTING_KEY = 'platform.ai_daily_credit_cap'

const capCache = createIsolateCache<number | null>(60_000)

export function clearAiDailyCapCache(): void {
  capCache.clear()
}

export async function getAiDailyCap(db: Db): Promise<number | null> {
  const cached = capCache.get('cap')
  if (cached !== undefined) return cached
  // The primary site's setting, or the copy a member pool was sent (control-plane.ts).
  const value = await getPlatformSetting(db, AI_DAILY_CAP_SETTING_KEY)
  const n = Number(value)
  const cap = value != null && Number.isFinite(n) && n >= 0 ? Math.floor(n) : null
  capCache.set('cap', cap)
  return cap
}

/** AI credits (team and visitor) every site except the primary one has used today (UTC): stored rows plus this isolate's unwritten counts. */
export async function platformAiCreditsToday(db: Db, primarySiteId: string | null, now = new Date()): Promise<number> {
  const day = utcDay(now)
  const conditions = [inArray(siteUsageDaily.metric, PLATFORM_CREDIT_METRICS), gte(siteUsageDaily.day, day)]
  if (primarySiteId) conditions.push(ne(siteUsageDaily.siteId, primarySiteId))
  const [r] = await db.select({ n: sql<number>`coalesce(sum(${siteUsageDaily.value}), 0)` })
    .from(siteUsageDaily)
    .where(and(...conditions))
  const unwritten = pendingUsage()
    .filter(p => (PLATFORM_CREDIT_METRICS as string[]).includes(p.metric) && p.day >= day && p.siteId !== primarySiteId)
    .reduce((sum, p) => sum + p.value, 0)
  return Number(r?.n ?? 0) + unwritten
}

// ── Allowance checks ───────────────────────────────────────────────────────────────────

export type AiAllowanceCheck =
  | { allowed: true }
  | { allowed: false, reason: 'plan', plan: PlanCheck }
  | { allowed: false, reason: 'plan_feature', feature: 'ai' }
  | { allowed: false, reason: 'platform', used: number, max: number }
  | { allowed: false, reason: 'no_plan' }

export const PLATFORM_AI_CAP_MESSAGE = 'AI is paused for today: the platform\'s daily AI allowance has been reached. It resets at midnight UTC. To keep going now, add your own AI key in Settings → AI.'

export const NO_PLAN_AI_MESSAGE = "The platform's AI isn't included with this site, because it has no hosting plan. To use AI now, add your own AI key in Settings → AI."

export const PLAN_FEATURE_AI_MESSAGE = 'AI Assistant & Generator is not included in your plan. Ask about a bigger plan.'

export function aiAllowanceMessage(check: Exclude<AiAllowanceCheck, { allowed: true }>): string {
  if (check.reason === 'platform') return PLATFORM_AI_CAP_MESSAGE
  if (check.reason === 'no_plan') return NO_PLAN_AI_MESSAGE
  if (check.reason === 'plan_feature') return PLAN_FEATURE_AI_MESSAGE
  return planLimitMessage(check.plan.key, check.plan.max ?? 0)
}

/**
 * Can this site make a platform-paid AI call costing `credits`? Only the plan and the
 * daily cap are checked — site-paid calls never come here. Usage is only known after a
 * text call, so text calls check with 1 credit; a site can go over by one call's worth.
 */
export async function checkAiAllowance(event: H3Event, credits = 1, trigger: AiTrigger = 'team', siteId = event.context?.siteId ?? undefined): Promise<AiAllowanceCheck> {
  if (!siteId) return { allowed: true }
  const db = useDb(event)
  if (!(await isHostingPlatform(db))) return { allowed: true }
  // The operator's own site is never limited (and never has a plan to read).
  if (await isPrimarySite(event, siteId)) return { allowed: true }

  // A customer site with no plan would otherwise be unlimited on the operator's bill, held
  // back only by the daily cap — e.g. a site created by hand in Super Admin → Sites with the
  // plan left unset. No plan means no AI the platform pays for; the site's own key still works.
  if (!(await getSitePlan(db, siteId))) return { allowed: false, reason: 'no_plan' }
  if (trigger === 'team' && !(await planIncludes(db, siteId, 'ai'))) {
    return { allowed: false, reason: 'plan_feature', feature: 'ai' }
  }
  const plan = await checkPlanLimit(db, siteId, PLAN_KEY[trigger], credits)
  if (!plan.allowed) return { allowed: false, reason: 'plan', plan }

  const max = await getAiDailyCap(db)
  if (max === null) return { allowed: true }
  const primary = await getPrimarySite(event)
  const used = await platformAiCreditsToday(db, primary?.id ?? null)
  if (used + credits > max) return { allowed: false, reason: 'platform', used, max }
  return { allowed: true }
}

/** Thrown from inside a model call (background AI treats any throw as "skip"). */
export class AiAllowanceError extends Error {
  constructor(readonly check: Exclude<AiAllowanceCheck, { allowed: true }>) {
    super(aiAllowanceMessage(check))
    this.name = 'AiAllowanceError'
  }
}

/** Throws the standard 403 (`data.code: 'plan_limit'`, or `'platform_ai_cap'`) when a platform-paid call isn't allowed. */
export async function assertAiAllowance(event: H3Event, credits = 1, trigger: AiTrigger = 'team'): Promise<void> {
  const check = await checkAiAllowance(event, credits, trigger)
  if (check.allowed) return
  throw allowanceForbidden(check)
}

/** The 403 for a refused allowance check (or an AiAllowanceError caught from inside a model call). */
export function allowanceForbidden(source: Exclude<AiAllowanceCheck, { allowed: true }> | AiAllowanceError) {
  const check = source instanceof AiAllowanceError ? source.check : source
  const message = aiAllowanceMessage(check)
  if (check.reason === 'plan') return forbidden(message, { code: 'plan_limit', limit: check.plan.key, used: check.plan.used, max: check.plan.max })
  if (check.reason === 'plan_feature') return forbidden(message, { code: 'plan_feature', feature: check.feature })
  if (check.reason === 'no_plan') return forbidden(message, { code: 'plan_limit', limit: 'ai', used: 0, max: 0 })
  return forbidden(message, { code: 'platform_ai_cap', used: check.used, max: check.max })
}

/**
 * Counts one AI call. `ai_calls` always goes up by one; the credits only for platform-paid
 * calls, into the team or visitor bucket. Never throws, like countUsage().
 */
export function recordAiCall(event: H3Event, payer: AiPayer, credits: number, trigger: AiTrigger = 'team'): void {
  countUsage(event, 'ai_calls')
  if (payer === 'platform') countUsage(event, CREDIT_METRIC[trigger], credits)
}

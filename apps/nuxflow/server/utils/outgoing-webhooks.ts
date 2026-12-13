import type { H3Event } from 'h3'
import { getRequestURL } from 'h3'
import { and, eq, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { siteSettings } from '@nuxflow/db/schema'
import { useDb, type Db } from './db'
import { encryptText, decryptText } from './encryption'
import { hmacSha256Hex } from './webhook-crypto'
import { deploymentSecret } from './signed-links'
import { bufferToHex } from './buffer'
import { isSafeUrl, safeFetch } from './ssrf'
import { withTimeout } from './timeout'
import { errorMessage } from './errors'
import { isPluginHookEvent, type PluginHookEvent } from '../../shared/lib/plugin-permissions'
import { planIncludes } from './hosting-plans'
import type { OutgoingWebhookSummary, OutgoingWebhookTestResult, WebhookDeliveryRecord } from '../../shared/lib/webhook-types'

export const OUTGOING_WEBHOOKS_SETTING_KEY = 'webhooks.outgoing'
export const MAX_OUTGOING_WEBHOOKS = 20
const DELIVERY_TIMEOUT_MS = 10_000
/** Deliveries listed per webhook (QA GAP-022: only the last one was shown). */
export const RECENT_DELIVERIES = 20
/** A failed delivery is tried once more after this long — inside waitUntil's 30 s. */
const RETRY_DELAY_MS = 2_000

export interface StoredOutgoingWebhook {
  id: string
  name: string
  url: string
  events: PluginHookEvent[]
  enabled: boolean
  /** Encrypted signing secret (`whsec_...`) — encrypted with the app encryption secret. */
  secretEncrypted: string
  createdAt: string
  lastDeliveryAt: string | null
  lastStatus: number | null
  lastError: string | null
  recent?: WebhookDeliveryRecord[]
}

/** Generates a random `whsec_<48 hex chars>` signing secret. */
export function generateWebhookSecret(): string {
  return `whsec_${bufferToHex(crypto.getRandomValues(new Uint8Array(24)))}`
}

export async function encryptWebhookSecret(plain: string): Promise<string> {
  return encryptText(plain, deploymentSecret())
}

export async function decryptWebhookSecret(stored: string): Promise<string> {
  try {
    return await decryptText(stored, deploymentSecret())
  }
  catch {
    return stored
  }
}

export function toWebhookSummary(w: StoredOutgoingWebhook): OutgoingWebhookSummary {
  return {
    id: w.id,
    name: w.name,
    url: w.url,
    events: w.events,
    enabled: w.enabled,
    createdAt: w.createdAt,
    lastDeliveryAt: w.lastDeliveryAt ?? null,
    lastStatus: w.lastStatus ?? null,
    lastError: w.lastError ?? null,
    recent: w.recent ?? [],
  }
}

function cleanRecent(value: unknown): WebhookDeliveryRecord[] {
  if (!Array.isArray(value)) return []
  return value.filter((r): r is WebhookDeliveryRecord => Boolean(r) && typeof r.at === 'string' && typeof r.event === 'string')
    .slice(0, RECENT_DELIVERIES)
}

/** The webhook with this delivery as its latest, and in its recent list. */
export function withDelivery(w: StoredOutgoingWebhook, record: WebhookDeliveryRecord): StoredOutgoingWebhook {
  return {
    ...w,
    lastDeliveryAt: record.at,
    lastStatus: record.status,
    lastError: record.error,
    recent: [record, ...(w.recent ?? [])].slice(0, RECENT_DELIVERIES),
  }
}

export async function readOutgoingWebhooks(db: Db, siteId: string): Promise<StoredOutgoingWebhook[]> {
  const [row] = await db.select({ value: siteSettings.value })
    .from(siteSettings)
    .where(and(eq(siteSettings.siteId, siteId), eq(siteSettings.key, OUTGOING_WEBHOOKS_SETTING_KEY)))
    .limit(1)
  if (!Array.isArray(row?.value)) return []
  return (row.value as StoredOutgoingWebhook[]).filter(
    w => w && typeof w.id === 'string' && typeof w.url === 'string' && Array.isArray(w.events),
  ).map(w => ({
    ...w,
    events: w.events.filter(isPluginHookEvent),
    lastDeliveryAt: w.lastDeliveryAt ?? null,
    lastStatus: w.lastStatus ?? null,
    lastError: w.lastError ?? null,
    recent: cleanRecent(w.recent),
  }))
}

export async function writeOutgoingWebhooks(db: Db, siteId: string, list: StoredOutgoingWebhook[]): Promise<void> {
  const [existing] = await db.select({ id: siteSettings.id })
    .from(siteSettings)
    .where(and(eq(siteSettings.siteId, siteId), eq(siteSettings.key, OUTGOING_WEBHOOKS_SETTING_KEY)))
    .limit(1)

  if (existing) {
    await db.update(siteSettings)
      .set({ value: list, updatedAt: sql`(datetime('now'))` })
      .where(and(eq(siteSettings.id, existing.id), eq(siteSettings.siteId, siteId)))
  }
  else {
    await db.insert(siteSettings).values({
      id: ulid(),
      siteId,
      key: OUTGOING_WEBHOOKS_SETTING_KEY,
      value: list,
    })
  }
}

export function validateWebhookUrl(url: string, ownHosts: (string | null | undefined)[] = []): string | null {
  if (!isSafeUrl(url)) {
    return 'Webhook URL must be a public http(s) address (localhost and private IP ranges are blocked).'
  }
  // The site's own address: the Worker calling itself never reaches a separate service,
  // and other outbound checks refuse it too (QA GAP-022).
  const host = new URL(url).hostname.toLowerCase().replace(/^www\./, '')
  if (ownHosts.some(h => h && h.toLowerCase().replace(/^www\./, '') === host)) {
    return "Webhook URL can't be this site's own address. Point it at the service that should receive the events."
  }
  return null
}

/** The addresses a webhook may not point at: the one the request came in on and the site's own. */
export function webhookOwnHosts(event: H3Event): string[] {
  return [getRequestURL(event).hostname, event.context.siteDomain ?? ''].filter(Boolean)
}

/** Signs a webhook body using HMAC-SHA256 over `${timestamp}.${body}` (`t=...,v1=...`). */
export async function signWebhookPayload(secret: string, timestamp: number, body: string): Promise<string> {
  const sig = await hmacSha256Hex(secret, `${timestamp}.${body}`)
  return `t=${timestamp},v1=${sig}`
}

async function deliverOne(
  webhook: StoredOutgoingWebhook,
  eventName: string,
  siteId: string,
  data: Record<string, unknown>,
  deliveryId: string = ulid(),
  occurredAt: string = new Date().toISOString(),
): Promise<OutgoingWebhookTestResult> {
  const timestamp = Math.floor(Date.now() / 1000)
  const body = JSON.stringify({ id: deliveryId, event: eventName, siteId, occurredAt, data })
  const secret = await decryptWebhookSecret(webhook.secretEncrypted)
  const signature = await signWebhookPayload(secret, timestamp, body)

  try {
    const res = await withTimeout(
      safeFetch(webhook.url, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'user-agent': 'NuxFlow-Webhooks/1.0',
          'x-nuxflow-event': eventName,
          'x-nuxflow-delivery': deliveryId,
          'x-nuxflow-timestamp': String(timestamp),
          'x-nuxflow-signature': signature,
        },
        body,
      }),
      DELIVERY_TIMEOUT_MS,
      `Timed out after ${DELIVERY_TIMEOUT_MS / 1000}s`,
    )
    await res.body?.cancel()
    if (!res.ok) {
      return { ok: false, status: res.status, error: `Endpoint answered HTTP ${res.status}` }
    }
    return { ok: true, status: res.status, error: null }
  }
  catch (err) {
    return { ok: false, status: null, error: errorMessage(err, 'Delivery failed') }
  }
}

/** Worth trying again: no answer, a timeout, rate limiting or a server error. */
function isRetryable(result: OutgoingWebhookTestResult): boolean {
  return !result.ok && (result.status === null || result.status === 429 || result.status >= 500)
}

/**
 * Delivers, and on a failure worth retrying sends the same delivery (same id, timestamp
 * re-signed) once more after a short wait. Payloads aren't kept, so this is the only retry.
 */
async function deliverWithRetry(webhook: StoredOutgoingWebhook, eventName: string, siteId: string, data: Record<string, unknown>, wait = RETRY_DELAY_MS): Promise<{ result: OutgoingWebhookTestResult; record: WebhookDeliveryRecord }> {
  const deliveryId = ulid()
  const occurredAt = new Date().toISOString()
  let result = await deliverOne(webhook, eventName, siteId, data, deliveryId, occurredAt)
  let attempts = 1
  if (isRetryable(result)) {
    await new Promise(resolve => setTimeout(resolve, wait))
    result = await deliverOne(webhook, eventName, siteId, data, deliveryId, occurredAt)
    attempts = 2
  }
  return { result, record: { at: new Date().toISOString(), event: eventName, deliveryId, status: result.status, error: result.error, attempts } }
}

/** Sends a synchronous `webhook.test` ping and updates last-delivery status on the webhook. */
export async function sendTestWebhook(db: Db, siteId: string, webhookId: string): Promise<OutgoingWebhookTestResult | null> {
  const all = await readOutgoingWebhooks(db, siteId)
  const idx = all.findIndex(w => w.id === webhookId)
  if (idx === -1) return null
  const target = all[idx]!
  // No retry for a test: the person is waiting for the answer.
  const deliveryId = ulid()
  const result = await deliverOne(target, 'webhook.test', siteId, {
    message: 'Test ping from NuxFlow',
    webhookId: target.id,
    webhookName: target.name,
  }, deliveryId)
  all[idx] = withDelivery(target, { at: new Date().toISOString(), event: 'webhook.test', deliveryId, status: result.status, error: result.error, attempts: 1 })
  await writeOutgoingWebhooks(db, siteId, all)
  return result
}

/**
 * Delivers an event to all enabled outgoing webhooks subscribed to `hook`.
 * Called from `dispatchPluginHook` (runs in `waitUntil`, never blocks or fails the triggering action).
 */
export async function dispatchOutgoingWebhooks(
  event: H3Event,
  siteId: string,
  hook: PluginHookEvent,
  getData: () => Promise<Record<string, unknown>>,
): Promise<number> {
  const db = useDb(event)
  if (!(await planIncludes(db, siteId, 'developer'))) return 0
  const all = await readOutgoingWebhooks(db, siteId)
  const targets = all.filter(w => w.enabled && w.events.includes(hook))
  if (!targets.length) return 0

  const payload = await getData()
  const outcomes = await Promise.all(targets.map(async (w) => {
    const { result, record } = await deliverWithRetry(w, hook, siteId, payload)
    if (!result.ok) {
      console.error(`[outgoing-webhooks] ${hook} → ${w.id} (${w.url}) failed after ${record.attempts} tries:`, result.error)
    }
    return { id: w.id, record }
  }))

  // Best-effort record of the deliveries. Read again first: the list read above is up to
  // ~20 s old by now, and an admin may have edited a webhook meanwhile.
  try {
    const byId = new Map(outcomes.map(o => [o.id, o.record]))
    const fresh = await readOutgoingWebhooks(db, siteId)
    const updated = fresh.map((w) => {
      const r = byId.get(w.id)
      return r ? withDelivery(w, r) : w
    })
    await writeOutgoingWebhooks(db, siteId, updated)
  }
  catch (err) {
    console.error('[outgoing-webhooks] Failed to record delivery status:', err)
  }
  return targets.length
}

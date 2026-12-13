import type { PluginHookEvent } from './plugin-permissions'

/** One delivery, newest first in `recent` — what was sent isn't kept (it can hold people's details). */
export interface WebhookDeliveryRecord {
  at: string
  event: string
  /** The X-NuxFlow-Delivery id; the same on a retry, so a receiver can skip duplicates. */
  deliveryId: string
  status: number | null
  error: string | null
  /** 2 when the first try failed and it was sent again. */
  attempts: number
}

export interface OutgoingWebhookSummary {
  id: string
  name: string
  url: string
  events: PluginHookEvent[]
  enabled: boolean
  createdAt: string
  lastDeliveryAt: string | null
  lastStatus: number | null
  lastError: string | null
  recent: WebhookDeliveryRecord[]
}

export interface OutgoingWebhooksResponse {
  webhooks: OutgoingWebhookSummary[]
  events: Array<{ key: PluginHookEvent; description: string }>
}

export interface OutgoingWebhookCreateResponse {
  webhook: OutgoingWebhookSummary
  /** Shown once on creation or rotation — store it to verify X-NuxFlow-Signature. */
  secret: string
}

export interface OutgoingWebhookTestResult {
  ok: boolean
  status: number | null
  error: string | null
}

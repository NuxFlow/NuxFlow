import type { PluginHookEvent } from './plugin-permissions'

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

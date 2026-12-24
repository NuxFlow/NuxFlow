import { fetchBytesCapped } from '../bounded-fetch'
import { checkClientMetadata, isClientIdUrl, type ClientMetadata } from '../../../shared/lib/oauth'

// An app tells us who it is with a Client ID Metadata Document: its client_id is an https
// URL serving JSON with its name and redirect addresses (MCP authorization 2026-07-28,
// "Client ID Metadata Documents"). Fetched through safeFetch (no private addresses, every
// redirect re-checked), small, and kept a few minutes per isolate.

const MAX_BYTES = 16 * 1024
const TIMEOUT_MS = 5000
const CACHE_MS = 5 * 60_000
const CACHE_MAX = 200

const cache = new Map<string, { at: number; value: ClientMetadata | { problem: string } }>()

/** The app's checked details, or why it can't connect. Never throws. */
export async function fetchClientMetadata(clientId: string): Promise<ClientMetadata | { problem: string }> {
  if (!isClientIdUrl(clientId)) {
    return { problem: 'This app identifies itself in a way this site doesn\'t support (its client id must be an https web address with its details).' }
  }
  const hit = cache.get(clientId)
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.value

  let value: ClientMetadata | { problem: string }
  try {
    const { bytes } = await fetchBytesCapped(clientId, MAX_BYTES, TIMEOUT_MS)
    value = checkClientMetadata(JSON.parse(new TextDecoder().decode(bytes)), clientId)
  } catch {
    value = { problem: 'The app\'s details couldn\'t be read from its web address.' }
  }
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!)
  cache.set(clientId, { at: Date.now(), value })
  return value
}

/** For tests. */
export function clearClientMetadataCache(): void {
  cache.clear()
}

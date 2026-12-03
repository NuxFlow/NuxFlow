// Plugin signature verification (ML-DSA-87, see shared/lib/ml-dsa.ts) and SHA-256 integrity
// utilities. Never imports node:crypto.

import { sha256Hex } from './buffer'
import { verifyMlDsa } from '../../shared/lib/ml-dsa'
import { httpError } from './response'

export interface SigningPayload {
  id: string
  version: string
  serverChecksum: string  // SHA-256 hex, or 'none'
  clientChecksum: string  // SHA-256 hex, or 'none'
  definitionsChecksum: string  // SHA-256 hex of serialized blockDefinitions JSON, or 'none'
  // SHA-256 hex of the raw capabilities JSON (permissions + settings form), when the plugin
  // declares any; signed as 'none' otherwise.
  capabilitiesChecksum?: string
}

// ── Canonical signing input ───────────────────────────────────────────────────
// v3 = ML-DSA-87. v1/v2 were the Ed25519 inputs; nothing signed under them verifies now.
// Mirrored byte for byte in packages/cli/src/utils/signing.ts.

export function pluginSigningInput(payload: SigningPayload): Uint8Array {
  return new TextEncoder().encode([
    'nuxflow-plugin-v3',
    payload.id,
    payload.version,
    payload.serverChecksum,
    payload.clientChecksum,
    payload.definitionsChecksum,
    payload.capabilitiesChecksum || 'none',
  ].join('\n'))
}

// ── SHA-256 integrity ─────────────────────────────────────────────────────────

export async function computeSha256(data: string): Promise<string> {
  return sha256Hex(data)
}

/**
 * Verifies that code loaded from KV matches the checksum stored in D1.
 * Throws 500 if tampered — this is a hard security failure, not a soft error.
 */
export async function assertCodeIntegrity(code: string, expectedChecksum: string, label: string): Promise<void> {
  const actual = await computeSha256(code)
  if (actual !== expectedChecksum) {
    throw httpError({
      status: 500,
      message: `Plugin ${label} integrity check failed — KV content does not match the stored checksum. The plugin may have been tampered with.`,
    })
  }
}

// ── Signature verification ───────────────────────────────────────────────────

/** Throws when the public key isn't an ML-DSA-87 key; false for a signature that doesn't match. */
export async function verifyPluginSignature(
  publicKey: string,
  payload: SigningPayload,
  signature: string,
): Promise<boolean> {
  return verifyMlDsa(publicKey, pluginSigningInput(payload), signature, 'nuxflow-plugin')
}

// ML-DSA-87 (FIPS 204) signing and SHA-256 integrity utilities. Plugins were signed with
// Ed25519 until Dec 2026; the NSA's post-quantum advisory listed EdDSA among the algorithms
// to move off, so keys and signatures are ML-DSA-87 now and older ones are refused.
//
// Mirrors apps/nuxflow/shared/lib/ml-dsa.ts and server/utils/plugin-signing.ts (this package
// is published on its own and can't import from the app) — keep the formats byte-identical:
//   public key   `mldsa87:<base64url of the 2,592-byte key>`
//   private key  `mldsa87-seed:<base64url of the 32-byte seed>`
//   signature    base64url of the 4,627-byte signature, context 'nuxflow-plugin'
// `@noble/post-quantum` is pure JS (audited), so this runs anywhere Node 22 does.
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js'

export interface SigningPayload {
  id: string
  version: string
  serverChecksum: string  // SHA-256 hex of raw server code, or 'none'
  clientChecksum: string  // SHA-256 hex of raw client bundle, or 'none'
  definitionsChecksum: string  // SHA-256 hex of serialized blockDefinitions JSON, or 'none'
  // SHA-256 hex of the raw capabilities JSON (permissions + settings), when the manifest
  // declares any; signed as 'none' otherwise.
  capabilitiesChecksum?: string
}

export interface KeyPair {
  privateKey: string  // `mldsa87-seed:…`
  publicKey: string   // `mldsa87:…`
}

export const PUBLIC_KEY_PREFIX = 'mldsa87:'
export const PRIVATE_KEY_PREFIX = 'mldsa87-seed:'
const SEED_BYTES = 32
const CONTEXT = new TextEncoder().encode('nuxflow-plugin')

// ── Encoding helpers ──────────────────────────────────────────────────────────

function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=/g, '')
}

function fromBase64Url(s: string): Uint8Array {
  const base64 = s.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes
}

function toHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer))
    .map(b => b.toString(16).padStart(2, '0'))
    .join('')
}

// ── Canonical signing input ───────────────────────────────────────────────────
// Covers plugin identity and exact code hashes — any code change invalidates the signature.
// v3 = ML-DSA-87 (v1/v2 were Ed25519).

export function canonicalInput(payload: SigningPayload): Uint8Array {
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

// ── SHA-256 ───────────────────────────────────────────────────────────────────

export async function computeSha256(data: string): Promise<string> {
  const buffer = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data))
  return toHex(buffer)
}

// ── Keys ──────────────────────────────────────────────────────────────────────

/** True for a key in the current (ML-DSA-87) format — false for an old Ed25519 key. */
export function isCurrentPublicKey(publicKey: string | undefined): boolean {
  return typeof publicKey === 'string' && publicKey.startsWith(PUBLIC_KEY_PREFIX)
}

function seedFrom(privateKey: string): Uint8Array {
  if (!privateKey.startsWith(PRIVATE_KEY_PREFIX)) {
    throw new Error('This private key is from before NuxFlow moved plugin signing to ML-DSA-87. Run `nuxflow plugin keygen` to make a new key pair.')
  }
  const seed = fromBase64Url(privateKey.slice(PRIVATE_KEY_PREFIX.length))
  if (seed.length !== SEED_BYTES) throw new Error('The private key is damaged (wrong length).')
  return seed
}

export async function generateKeyPair(): Promise<KeyPair> {
  const seed = crypto.getRandomValues(new Uint8Array(SEED_BYTES))
  const { publicKey } = ml_dsa87.keygen(seed)
  return {
    privateKey: PRIVATE_KEY_PREFIX + toBase64Url(seed),
    publicKey: PUBLIC_KEY_PREFIX + toBase64Url(publicKey),
  }
}

/** The public key that belongs to a private key (to check the manifest's key matches). */
export function publicKeyFor(privateKey: string): string {
  return PUBLIC_KEY_PREFIX + toBase64Url(ml_dsa87.keygen(seedFrom(privateKey)).publicKey)
}

// ── Sign / verify ─────────────────────────────────────────────────────────────

export async function signPayload(privateKey: string, payload: SigningPayload): Promise<string> {
  const { secretKey } = ml_dsa87.keygen(seedFrom(privateKey))
  return toBase64Url(ml_dsa87.sign(canonicalInput(payload), secretKey, { context: CONTEXT }))
}

export async function verifyPayload(publicKey: string, payload: SigningPayload, signature: string): Promise<boolean> {
  if (!isCurrentPublicKey(publicKey)) return false
  try {
    return ml_dsa87.verify(fromBase64Url(signature), canonicalInput(payload), fromBase64Url(publicKey.slice(PUBLIC_KEY_PREFIX.length)), { context: CONTEXT })
  } catch {
    return false
  }
}

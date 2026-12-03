// ML-DSA-87 (FIPS 204) signatures — what plugin packages and the starter catalog are signed
// with. Replaced Ed25519 in Dec 2026, after the NSA's post-quantum advisory listed EdDSA among
// the algorithms to move off. `@noble/post-quantum` is pure JS (audited), so this runs the same
// in the Worker, Node scripts and tests — Web Crypto has no ML-DSA in Workers.
//
// Keys and signatures are text so they fit the existing columns and JSON fields:
//   public key   `mldsa87:<base64url of the 2,592-byte key>`
//   private key  `mldsa87-seed:<base64url of the 32-byte seed>` (FIPS 204 allows the seed as
//                the private key; the full key is derived from it when signing)
//   signature    base64url of the 4,627-byte signature
// The prefix names the algorithm, so a key of any other kind (an old Ed25519 SPKI key) is
// refused rather than misread, and a future change of algorithm is a new prefix.
//
// Every signature is bound to a context string (FIPS 204's `ctx`), so a plugin signature can
// never be passed off as a catalog signature or the other way round.
//
// The CLI (packages/cli/src/utils/signing.ts) keeps its own copy of the signing half — it's
// published on its own and can't import from the app. Keep the formats identical.
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js'
import { base64ToBytes, bytesToBase64Url } from './base64'

export const ML_DSA_PUBLIC_PREFIX = 'mldsa87:'
export const ML_DSA_SEED_PREFIX = 'mldsa87-seed:'
export const ML_DSA_PUBLIC_KEY_BYTES = 2592
export const ML_DSA_SIGNATURE_BYTES = 4627
const SEED_BYTES = 32

/** What a signature is for — part of what's signed. */
export type SignatureContext = 'nuxflow-plugin' | 'nuxflow-starter-catalog'

export interface MlDsaKeyPair {
  privateKey: string
  publicKey: string
}

function decodeExact(b64: string, length: number, what: string): Uint8Array {
  let bytes: Uint8Array
  try {
    bytes = base64ToBytes(b64)
  } catch {
    throw new Error(`${what} is not valid base64url`)
  }
  if (bytes.length !== length) throw new Error(`${what} has the wrong length for ML-DSA-87`)
  return bytes
}

/** Decodes a `mldsa87:` public key. Throws a readable Error for any other format. */
export function decodePublicKey(publicKey: string): Uint8Array {
  if (!publicKey.startsWith(ML_DSA_PUBLIC_PREFIX)) {
    throw new Error('Public key is not an ML-DSA-87 key (expected it to start with "mldsa87:")')
  }
  return decodeExact(publicKey.slice(ML_DSA_PUBLIC_PREFIX.length), ML_DSA_PUBLIC_KEY_BYTES, 'Public key')
}

function decodeSeed(privateKey: string): Uint8Array {
  if (!privateKey.startsWith(ML_DSA_SEED_PREFIX)) {
    throw new Error('Private key is not an ML-DSA-87 key (expected it to start with "mldsa87-seed:")')
  }
  return decodeExact(privateKey.slice(ML_DSA_SEED_PREFIX.length), SEED_BYTES, 'Private key')
}

const encodeContext = (context: SignatureContext) => new TextEncoder().encode(context)

export function generateMlDsaKeyPair(): MlDsaKeyPair {
  const seed = globalThis.crypto.getRandomValues(new Uint8Array(SEED_BYTES))
  const { publicKey } = ml_dsa87.keygen(seed)
  return {
    privateKey: ML_DSA_SEED_PREFIX + bytesToBase64Url(seed),
    publicKey: ML_DSA_PUBLIC_PREFIX + bytesToBase64Url(publicKey),
  }
}

/** The `mldsa87:` public key belonging to a `mldsa87-seed:` private key. */
export function publicKeyFor(privateKey: string): string {
  return ML_DSA_PUBLIC_PREFIX + bytesToBase64Url(ml_dsa87.keygen(decodeSeed(privateKey)).publicKey)
}

export function signMlDsa(privateKey: string, message: Uint8Array, context: SignatureContext): string {
  const { secretKey } = ml_dsa87.keygen(decodeSeed(privateKey))
  return bytesToBase64Url(ml_dsa87.sign(message, secretKey, { context: encodeContext(context) }))
}

/**
 * True only for a valid ML-DSA-87 signature by `publicKey` over `message` in `context`.
 * Throws (readable Error) when the public key itself is malformed; a malformed signature is
 * simply not valid.
 */
export function verifyMlDsa(publicKey: string, message: Uint8Array, signature: string, context: SignatureContext): boolean {
  const key = decodePublicKey(publicKey)
  let sig: Uint8Array
  try {
    sig = decodeExact(signature, ML_DSA_SIGNATURE_BYTES, 'Signature')
  } catch {
    return false
  }
  try {
    return ml_dsa87.verify(sig, message, key, { context: encodeContext(context) })
  } catch {
    return false
  }
}

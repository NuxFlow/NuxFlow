import { describe, it, expect } from 'vitest'
import { ml_dsa87 } from '@noble/post-quantum/ml-dsa.js'
import {
  canonicalInput,
  computeSha256,
  generateKeyPair,
  isCurrentPublicKey,
  publicKeyFor,
  signPayload,
  verifyPayload,
  type SigningPayload,
} from '../src/utils/signing'

function base64UrlToBytes(s: string): Uint8Array {
  const base64 = s.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
  return Uint8Array.from(binary, c => c.charCodeAt(0))
}

const base: SigningPayload = {
  id: 'my-plugin',
  version: '0.1.0',
  serverChecksum: 'a'.repeat(64),
  clientChecksum: 'none',
  definitionsChecksum: 'none',
}

describe('CLI signing utilities', () => {
  it('computes SHA-256 hex matching Web Crypto', async () => {
    const hash = await computeSha256('hello world')
    expect(hash).toBe('b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9')
  })

  it('generates an ML-DSA-87 key pair in the documented text format', async () => {
    const { privateKey, publicKey } = await generateKeyPair()
    expect(privateKey).toMatch(/^mldsa87-seed:[\w-]+$/)
    expect(publicKey).toMatch(/^mldsa87:[\w-]+$/)
    expect(base64UrlToBytes(privateKey.slice('mldsa87-seed:'.length))).toHaveLength(32)
    expect(base64UrlToBytes(publicKey.slice('mldsa87:'.length))).toHaveLength(2592)
    expect(publicKeyFor(privateKey)).toBe(publicKey)
    expect(isCurrentPublicKey(publicKey)).toBe(true)
  })

  it('signs a raw FIPS 204 signature over the v3 input with the nuxflow-plugin context', async () => {
    const { privateKey, publicKey } = await generateKeyPair()
    const payload = { ...base, capabilitiesChecksum: 'c'.repeat(64) }
    const sig = await signPayload(privateKey, payload)
    expect(base64UrlToBytes(sig)).toHaveLength(4627)
    const pk = base64UrlToBytes(publicKey.slice('mldsa87:'.length))
    const context = new TextEncoder().encode('nuxflow-plugin')
    expect(ml_dsa87.verify(base64UrlToBytes(sig), canonicalInput(payload), pk, { context })).toBe(true)
    // Bound to the context: the same bytes without it don't verify.
    expect(ml_dsa87.verify(base64UrlToBytes(sig), canonicalInput(payload), pk)).toBe(false)
    expect(new TextDecoder().decode(canonicalInput(payload)).split('\n')[0]).toBe('nuxflow-plugin-v3')
  })

  it('covers every field — changing any one breaks the signature', async () => {
    const { privateKey, publicKey } = await generateKeyPair()
    const sig = await signPayload(privateKey, base)
    expect(await verifyPayload(publicKey, base, sig)).toBe(true)
    for (const change of [
      { id: 'other' }, { version: '0.1.1' }, { serverChecksum: 'b'.repeat(64) },
      { clientChecksum: 'b'.repeat(64) }, { definitionsChecksum: 'b'.repeat(64) },
      { capabilitiesChecksum: 'b'.repeat(64) },
    ]) {
      expect(await verifyPayload(publicKey, { ...base, ...change }, sig)).toBe(false)
    }
  })

  it('refuses an old Ed25519 key', async () => {
    const oldPrivate = 'MC4CAQAwBQYDK2VwBCIEIL0P1pLt5tO4mUFvMHqT0p8lXwT8mN3kW4Z2nB6Ax8sI'
    await expect(signPayload(oldPrivate, base)).rejects.toThrow(/keygen/)
    expect(isCurrentPublicKey('MCowBQYDK2VwAyEAACK3-jhAe181gyLH3ia0NMdXRwKM3ktFPgYPNXjx6To')).toBe(false)
  })
})

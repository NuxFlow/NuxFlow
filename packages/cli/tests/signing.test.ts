import { describe, it, expect } from 'vitest'
import { computeSha256, generateKeyPair, signPayload, type SigningPayload } from '../src/utils/signing'

function base64UrlToBytes(s: string): ArrayBuffer {
  const base64 = s.replace(/-/g, '+').replace(/_/g, '/')
  const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
  return bytes.buffer
}

function canonicalInput(payload: SigningPayload): ArrayBuffer {
  const lines = [
    payload.capabilitiesChecksum ? 'nuxflow-plugin-v2' : 'nuxflow-plugin-v1',
    payload.id,
    payload.version,
    payload.serverChecksum,
    payload.clientChecksum,
    payload.definitionsChecksum,
  ]
  if (payload.capabilitiesChecksum) lines.push(payload.capabilitiesChecksum)
  return new TextEncoder().encode(lines.join('\n')).buffer as ArrayBuffer
}

describe('CLI signing utilities', () => {
  it('computes SHA-256 hex matching Web Crypto', async () => {
    const hash = await computeSha256('hello world')
    expect(hash).toBe('b94d27b9934d3e08a52e52d7da7dabfac484efe37a5380ee9088f7ace2efcde9')
  })

  it('generates an Ed25519 keypair and signs v1 and v2 payloads verifiably', async () => {
    const { privateKey, publicKey } = await generateKeyPair()
    const spkiKey = await crypto.subtle.importKey(
      'spki',
      base64UrlToBytes(publicKey),
      { name: 'Ed25519' },
      false,
      ['verify'],
    )

    const v1: SigningPayload = {
      id: 'my-plugin',
      version: '0.1.0',
      serverChecksum: await computeSha256('export default {}'),
      clientChecksum: 'none',
      definitionsChecksum: 'none',
    }
    const sigV1 = await signPayload(privateKey, v1)
    const okV1 = await crypto.subtle.verify({ name: 'Ed25519' }, spkiKey, base64UrlToBytes(sigV1), canonicalInput(v1))
    expect(okV1).toBe(true)

    const v2: SigningPayload = {
      ...v1,
      capabilitiesChecksum: await computeSha256('{"permissions":["storage"],"settings":[]}'),
    }
    const sigV2 = await signPayload(privateKey, v2)
    const okV2 = await crypto.subtle.verify({ name: 'Ed25519' }, spkiKey, base64UrlToBytes(sigV2), canonicalInput(v2))
    expect(okV2).toBe(true)
    expect(sigV1).not.toBe(sigV2)
  })
})

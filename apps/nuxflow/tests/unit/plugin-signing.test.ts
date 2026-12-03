import { describe, it, expect } from 'vitest'
import { computeSha256, verifyPluginSignature, assertCodeIntegrity, pluginSigningInput } from '../../server/utils/plugin-signing'
import { generateMlDsaKeyPair, signMlDsa } from '../../shared/lib/ml-dsa'
import type { SigningPayload } from '../../server/utils/plugin-signing'
import * as cliSigning from '../../../../packages/cli/src/utils/signing'

// Set createError global so assertCodeIntegrity can throw it
;(globalThis as Record<string, unknown>).createError = ({ statusCode, message }: { statusCode?: number; message?: string }) => {
  const err = new Error(message ?? 'Error') as Error & { statusCode: number }
  err.statusCode = statusCode ?? 500
  return err
}

describe('computeSha256', () => {
  it('returns a 64-char hex string', async () => {
    const hash = await computeSha256('hello')
    expect(hash).toHaveLength(64)
    expect(hash).toMatch(/^[0-9a-f]+$/)
  })

  it('returns the known SHA-256 of empty string', async () => {
    // SHA-256('') = e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
    const hash = await computeSha256('')
    expect(hash).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
  })

  it('produces identical output for identical input', async () => {
    const a = await computeSha256('test')
    const b = await computeSha256('test')
    expect(a).toBe(b)
  })

  it('produces different output for different input', async () => {
    const a = await computeSha256('foo')
    const b = await computeSha256('bar')
    expect(a).not.toBe(b)
  })
})

describe('assertCodeIntegrity', () => {
  it('passes when code matches the expected checksum', async () => {
    const code = 'export default function() {}'
    const checksum = await computeSha256(code)
    await expect(assertCodeIntegrity(code, checksum, 'test-plugin')).resolves.toBeUndefined()
  })

  it('throws 500 when code has been tampered with', async () => {
    const code = 'export default function() {}'
    await expect(assertCodeIntegrity(code, 'deadbeef'.repeat(8), 'test-plugin')).rejects.toMatchObject({
      statusCode: 500,
    })
  })
})

describe('verifyPluginSignature (ML-DSA-87)', () => {
  const { privateKey, publicKey } = generateMlDsaKeyPair()
  const payload: SigningPayload = {
    id: 'my-plugin',
    version: '2.1.0',
    serverChecksum: 'abc123def456',
    clientChecksum: 'none',
    definitionsChecksum: 'none',
  }
  const sign = (p: SigningPayload, context: 'nuxflow-plugin' | 'nuxflow-starter-catalog' = 'nuxflow-plugin') =>
    signMlDsa(privateKey, pluginSigningInput(p), context)

  it('returns true for a valid signature', async () => {
    expect(await verifyPluginSignature(publicKey, payload, sign(payload))).toBe(true)
  })

  it('returns false for a tampered payload', async () => {
    expect(await verifyPluginSignature(publicKey, { ...payload, version: '9.9.9' }, sign(payload))).toBe(false)
  })

  it('returns false for a garbled or truncated signature', async () => {
    expect(await verifyPluginSignature(publicKey, payload, 'A'.repeat(88))).toBe(false)
    expect(await verifyPluginSignature(publicKey, payload, sign(payload).slice(0, -8))).toBe(false)
  })

  it('returns false for a signature made for the starter catalog with the same key', async () => {
    expect(await verifyPluginSignature(publicKey, payload, sign(payload, 'nuxflow-starter-catalog'))).toBe(false)
  })

  it('throws for an old Ed25519 public key, so the install says why', async () => {
    await expect(verifyPluginSignature('MCowBQYDK2VwAyEAACK3-jhAe181gyLH3ia0NMdXRwKM3ktFPgYPNXjx6To', payload, sign(payload)))
      .rejects.toThrow(/ML-DSA-87/)
  })

  it('signs v3 input, with capabilities always present', () => {
    expect(new TextDecoder().decode(pluginSigningInput(payload)).split('\n')).toEqual([
      'nuxflow-plugin-v3', 'my-plugin', '2.1.0', 'abc123def456', 'none', 'none', 'none',
    ])
  })
})

describe('capabilities signing', () => {
  const base: SigningPayload = {
    id: 'cap-plugin',
    version: '1.0.0',
    serverChecksum: 'aaa',
    clientChecksum: 'none',
    definitionsChecksum: 'none',
  }

  it('verifies a package signed by the CLI with capabilities, end to end', async () => {
    const { privateKey, publicKey } = await cliSigning.generateKeyPair()
    const payload = { ...base, capabilitiesChecksum: await cliSigning.computeSha256('{"permissions":["storage"],"settings":[]}') }
    const sig = await cliSigning.signPayload(privateKey, payload)
    expect(await verifyPluginSignature(publicKey, payload, sig)).toBe(true)
  })

  it('refuses changed capabilities, and capabilities stripped from a signature', async () => {
    const { privateKey, publicKey } = await cliSigning.generateKeyPair()
    const payload = { ...base, capabilitiesChecksum: 'c1' }
    const sig = await cliSigning.signPayload(privateKey, payload)
    expect(await verifyPluginSignature(publicKey, { ...payload, capabilitiesChecksum: 'c2' }, sig)).toBe(false)
    expect(await verifyPluginSignature(publicKey, base, sig)).toBe(false)
  })

  it('does not accept a signature without capabilities as covering capabilities', async () => {
    const { privateKey, publicKey } = await cliSigning.generateKeyPair()
    const sig = await cliSigning.signPayload(privateKey, base)
    expect(await verifyPluginSignature(publicKey, base, sig)).toBe(true)
    expect(await verifyPluginSignature(publicKey, { ...base, capabilitiesChecksum: 'c1' }, sig)).toBe(false)
  })
})

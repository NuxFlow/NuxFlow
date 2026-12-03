// The starter-site catalog: fetched from the configured URL, its ML-DSA-87 signature checked
// against a pinned key, cached per isolate. A catalog that can't be fetched or doesn't verify
// is reported as an error and simply leaves the built-in starters — never a failed page.
import { useRuntimeConfig } from 'nitropack/runtime'
import {
  catalogSigningInput,
  starterCatalogFileSchema,
  starterCatalogPayloadSchema,
  type StarterCatalogEntry,
} from '../../../shared/lib/starters'
import { verifyMlDsa } from '../../../shared/lib/ml-dsa'
import { bufferToHex } from '../buffer'
import { withTimeout } from '../timeout'

/** The NuxFlow project's starter catalog. Operators can point at their own with NUXT_STARTERS_CATALOG_URL. */
export const DEFAULT_STARTERS_CATALOG_URL = 'https://starters.nuxflow.dev/catalog.json'
/**
 * Public half of the key the official catalog is signed with (`pnpm starters:build`).
 * An operator running their own catalog sets NUXT_STARTERS_PUBLIC_KEY to theirs.
 * ML-DSA-87 (`mldsa87:…`, shared/lib/ml-dsa.ts), split into lines only to keep them readable.
 */
export const DEFAULT_STARTERS_PUBLIC_KEY = [
  'mldsa87:l6YgzPyBSGZHs6nycZACKzRZjnx3Cex5-pi6tDHIf7ywusNYZH_ae7cMHwmjbOhDKAN2dR85BIW5nVEQBjvxiY8z',
  'wF4crsYg47truz0t-kAhM8Vm1-Q1XM_f2aElCo0znXwSB6JSjswoB-Bavto9eCr87oq6iYpqZp3QT5IXxjyBwAhLT8LlxmAI',
  '3ftpyr1FYOLsqPG_d-6h4sVw8qaLs_u8aq8IZN7CKjz0mt_156hy2Cv_sOV5ojALI14L9GkoIU_8F-KaSiF4VrWlG0js3mKp',
  '_5GtQDFuCmWtjooqZhH3-Mv79oIpItlN5Olws7-fwCIML_9XQaZrhXOByNkUqYx5IbJwlQHpGBqDIXDk3YTRcaujqOLGIM7P',
  'tW8lrgy7bzL3G18Go686peWeBD7bUz2i4VRTyH6se9CHpLi2gKomRmOgjyKEboeyQZN8WzI4ltFLdlYMLQmupGjQdKof0LP1',
  'c-5KpK9ZksgxOQ1YRZh3aMSizXkhUbX17_4YTfTWWeAFYA9a-MkTKVYU4FKNg0ntAC5VetxIeV6L5dbqAG0Uvpe8VqRB5gU1',
  '7swMRuPfGbkCxEWXmDRwm6IiRXN7kB6qiYmNvKvomdXgkj-jIes-CaR7JD3eb-yuScU2eQELdYO_RyNnVd1oQnCLkdI8_ZcM',
  'BI1qgtSvWBx8ZIJ2yt_A8EjHguleCOubWTAxHGUvTwXU6WxuTIjczRDAo0YTrMkC8YtLBRDFJv-l-VZSwQH6b0BAaq2sYuvS',
  'xxdOOqngRK0MJlDC33doFf4qfAflIVoKSxwgnmHvIV8FiXv4qg5aOPWVPsTA78dEyn2m7Nt_yrP_Te4cgeoLtjEIILhU1AEV',
  'AjxHgHPNgi47THCkawoZnyAGxAwUCk_mCpWYA4fzFEXap2xAFSRCEAQYJF_wmX3eXGQYUVBbUESAREqjKI6KeJ54jEOzex4y',
  'ykN9PRifWd8f3lN1pRF_CuipU1_xwvqRFc27HqQRL-YKrR036P-ynPT5VLcOK41D_0nQwxzx8C-nbzhc2V_iSoqz8GYIaSZx',
  'khrEroP646sG9ae2uZlg2ohYK4U9ep1pJA0V-dfdEMH7w0kh42xDP3ysgLM2OWVNnk8ggwXiZEedX_tTdYa2oEyfgroj_zos',
  'JxQ1R2miiqknRaqeWI4Nww5BTdQDGd1n8I4xaRz7iT31yxLEqI6KY3uCRz-KosSjLvNOttyg9ktq_Fg_K6PAAXkHMOG0Ve0G',
  'jfG0kGNJRjF8u91k2pMa5KAg48WkVW9NciaBbpuHxgT0YHXqs0Pi5Vx715AzACHBSLD8BW3NFmdjcFueCLA6FMRDxeMK80Kr',
  '8O5BbI1foPodQP3dezLC8-0raIhRYPpOLSrUWrJxd1-0P1A4v6Mxlt5M9A0WbpmJ5eLem1CJjxXGqDilUp1bdL2FEBhtE-4a',
  'YSHQkPukxVwm2bNuk8STOMAAVgKLUU-f_NTtM39nS0FKrlwpRWgSTiJdtj7Iy_dZpNIO_sOGnvHyGzAoJCi4EBHF9Zf-zUD5',
  'FrwJsuFjpdHB3m0wFjtzOTItTZlgDesW5LUjS8mufD8efwLD_Z-674cd9TdQNq5WJB5PmXLqpmQWlNKVhq5QRuMep-s-iINy',
  '-TccVQmC28ma8KosGBWRr4eMKPSUndhDNDVgo20b1tdbyAfGpGicUGYvxkjPISZ3rAklE_6OoNaNvlQrPRNgNcbniSlwTrTq',
  'DrnxnXqgCCE7bQ4RNRwZg4zZttH2l7kZExl7DbA-XjZZpWeS0JHuJ_0QRbaJHFh87uTutUW7uOghEIK29KT04YMOZRP1-5Yc',
  'h8UHIWUgxTaXG22ZhDbLUoJrCbP30gGEWgXS1Kh0QWki-82gqWE2HSZiaw7_FS6hUk2nt4YcfCeMLSpSC0_4XlAl2PlQwhJk',
  'uj98nsdwV9BPj4Q2apN4P199psoeBMXDMex1dusT6mxrlxeOjIffCSseAYY3lJKvMexlEflVXDpZfoMUSXJRO4KWqejQq9ot',
  'ouNtu7CIrFU4juNqZRqsJ2PJzs1RmTZSYi8Qklp6jMU9DfmNO1am9MzPzXN5FQjePtrJ9hsegFinyOgVf25k8Y9EVYDVyeoj',
  'h26NUs7kYSQjeNkaLp-9yg4PwSEgPZYYc6JiZZyB0jvrMt2jS5YdQo-AUvgRbi8r4z2gRHIYyhXJtG2K22orf-fjajndi28C',
  'z7AxbpPYUL-lX-IXU4eQWrriuPRYSbRfPqHuUvF6k9E14tkCr3JGFOnEKy9xErzRPhFzyJOdv-VA2CN69h_4ftFzYi6hs56x',
  'PyNJE8nWjY8hrnBwiM1YI2HBlmsWkJMV56RvXubCgxmMBHRqihDzGuX5ebmtERlo8A2JZHFM2asFMmON3hoOLc4sbQ8LlFC8',
  '9u0zp-373SsrxdLHyYEhtBGjrN8BH72HIt6po0ddNAPTWViKaUfzmfiCgmhfjC4lHHOeD6EE733J9eFQvguzCWkjAxDHO2bL',
  'aGjzUKmqTDRnk5C8UEdJ3li8sAWphOMRpXpGIfxG-3_TNTeh237ET9hGCCV2Vpi6zYMqdDzGJ89ad_yeDGMwG_gAc1hhPCbH',
  'gcvsRTi0hEiaxQ04P1IFUZGgdHp3z--PGXhKGKUf89bSdnK2_ipgOyEIfPCAUUL6idEqq8OGT3Ix5-ldSoEY2szLzqwUl74k',
  'h04_Gmzu7DCtm8A4vfBzXDbLHYGxcsPFTq9a7CBr97NeZgow6Qt8U9LT5AMjtcmlv6jKi2USc_IIG8m4E96Q_RkfSQ8aerz_',
  'xUY0bdLU17W0F2hhK3q-0TY5OztIwlkeGWk_APgHmG3MSMM6JrZk1WE0SOFn1kpm1XCIwidurzIL62IHCTRDlgGbf2zdLjUH',
  '8uXLu9R8c5E41Y1CW3FdwUomOirzuNOBccDQRVQ095qW_k3S9JOdcmfkRmM-3X0QsIZy6ut0a8wc9ZakHngSvT0gL_y7SpTt',
  'dJqZpk_s_-HBcWMjgQyehbD4b-M608sSTESq48WZCxrHI738BpOylUEQ9iXjnN5dItZZgDERrOFLeqykwf2nVG6-L9Wf9rqK',
  'o3SoSNFgf_ZykQIoXAlim5UH6aAMb8ffRq3bnYB_ZPqVpP3GwvdxDjhbo_xyHSpfdc59UnWHemzcI61S6nGWfgi_6-Dc1f1g',
  'bRX5ixgzqltg_PNSVD-AMq0HhA4vDkXTumW60CR830119CgN4tJ3684YeTQEyGN9yCmScNkALaviTzEF4vaHjOIqg4qwCMpI',
  'Fbf6yG-F2ZL8A2ETLNfHkcYg_tipJrkKUp_je72iIS_NsSzysCS6C9c1g7h4t_bh_XRX63z1E55PpeZAh6NA6YH6tyZKLx4o',
  'l0KBlK9ILVaLT-0ZYaKrHjoM4b-n0XnCvbag41achgTpA5CRf3p2m0sRPaVxmt1KXr6ZVr2Yr_QKBPsxoqdvCEg7_3tJlvRT',
  'CvrTxUdD',
].join('')

const CACHE_MS = 10 * 60_000
const ERROR_CACHE_MS = 60_000
const FETCH_TIMEOUT_MS = 8_000
const MAX_CATALOG_BYTES = 2 * 1024 * 1024

export interface StarterCatalog {
  url: string
  starters: StarterCatalogEntry[]
}

export type CatalogResult = { catalog: StarterCatalog | null; error: string | null }

let cached: { key: string; at: number; result: CatalogResult } | null = null

export function clearStarterCatalogCache(): void {
  cached = null
}

export function starterCatalogConfig(): { url: string | null; publicKey: string } {
  const rc = useRuntimeConfig() as { startersCatalogUrl?: string; startersPublicKey?: string }
  const raw = (rc.startersCatalogUrl ?? DEFAULT_STARTERS_CATALOG_URL).trim()
  const url = raw === '' || raw === 'off' ? null : raw
  return { url, publicKey: (rc.startersPublicKey || DEFAULT_STARTERS_PUBLIC_KEY).trim() }
}

/** https only, except a local catalog for testing (`http://localhost:…`). */
export function isAllowedCatalogUrl(url: string): boolean {
  try {
    const u = new URL(url)
    if (u.username || u.password) return false
    if (u.protocol === 'https:') return true
    return u.protocol === 'http:' && (u.hostname === 'localhost' || u.hostname === '127.0.0.1')
  } catch {
    return false
  }
}

/** Verifies a published catalog.json's text and returns its starters. Throws a readable Error. */
export async function verifyStarterCatalog(text: string, publicKey: string): Promise<StarterCatalogEntry[]> {
  let file
  try {
    file = starterCatalogFileSchema.parse(JSON.parse(text))
  } catch {
    throw new Error('The starter catalog is not in the expected format.')
  }
  let ok: boolean
  try {
    ok = verifyMlDsa(publicKey, catalogSigningInput(file.payload), file.signature, 'nuxflow-starter-catalog')
  } catch {
    ok = false
  }
  if (!ok) throw new Error('The starter catalog\'s signature does not match, so it was not used.')
  let payload
  try {
    payload = starterCatalogPayloadSchema.parse(JSON.parse(file.payload))
  } catch {
    throw new Error('The starter catalog is not in the expected format.')
  }
  // One entry per id: the first wins (the build script never writes duplicates).
  const seen = new Set<string>()
  return payload.starters.filter(s => (seen.has(s.id) ? false : (seen.add(s.id), true)))
}

export async function getStarterCatalog(): Promise<CatalogResult> {
  const { url, publicKey } = starterCatalogConfig()
  if (!url) return { catalog: null, error: null }
  const key = `${url}|${publicKey}`
  if (cached && cached.key === key && Date.now() - cached.at < (cached.result.error ? ERROR_CACHE_MS : CACHE_MS)) {
    return cached.result
  }
  let result: CatalogResult
  try {
    if (!isAllowedCatalogUrl(url)) throw new Error('The starter catalog address must use https.')
    const res = await withTimeout(fetch(url, { headers: { accept: 'application/json' } }), FETCH_TIMEOUT_MS, 'starter catalog')
    if (!res.ok) throw new Error(`The starter catalog could not be loaded (HTTP ${res.status}).`)
    const text = await res.text()
    if (text.length > MAX_CATALOG_BYTES) throw new Error('The starter catalog is too large.')
    result = { catalog: { url, starters: await verifyStarterCatalog(text, publicKey) }, error: null }
  } catch (err) {
    const message = err instanceof Error && err.message.startsWith('The starter catalog')
      ? err.message
      : 'The starter catalog could not be reached right now.'
    console.warn('[starters] catalog unavailable:', err instanceof Error ? err.message : err)
    result = { catalog: null, error: message }
  }
  cached = { key, at: Date.now(), result }
  return result
}

/**
 * Downloads one file the catalog lists and checks its size and SHA-256. The path was
 * validated as relative and `..`-free, so it can only resolve under the catalog's folder.
 */
export async function fetchStarterFile(catalogUrl: string, file: { path: string; sha256: string; size: number }): Promise<Uint8Array> {
  const url = new URL(file.path, catalogUrl)
  if (!isAllowedCatalogUrl(url.toString())) throw new Error('Starter file address is not allowed.')
  const res = await withTimeout(fetch(url), 30_000, 'Timed out downloading a starter file.')
  if (!res.ok) throw new Error(`Couldn't download ${file.path} (HTTP ${res.status}).`)
  const bytes = new Uint8Array(await res.arrayBuffer())
  if (bytes.byteLength !== file.size || bufferToHex(await crypto.subtle.digest('SHA-256', bytes)) !== file.sha256) {
    throw new Error(`${file.path} doesn't match the catalog's checksum, so it was not used.`)
  }
  return bytes
}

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
  'mldsa87:tQ-Rt-u6mRxQsHN9WtVfyNaP7xGOzrZ-aKTSfWXgnveY9pU4OhJJfgpV4H9VRyDefD0DWjlg1HEdlLiT8wMT457d',
  'eVp0XeKThz_ZcLtqgEXedGgeLCZK2mCW23qvB0AesKNsnCq6Tu0TjC5knURamqfUFil0tdTAJu9LRiX0MxUGL2yLm95PzrlK',
  '1AsL1-09zz2398pk7qRMwRmpQ6euEmFs1LdBjLfwJx8gANhbkSqBmmKKEhHnzSQf5RNJywA-YMRnXuoDXkJ85FKhhQ2msHNU',
  'pgM_NncMZki8NvodOFDK1aKhDyNHbl90BH9UF7NFEwbh1ceHw9WmvLXKGM-m2GKGfTOkRQjTQWdjwPCUtDa8SW-DUP1IiteH',
  '37s3RXtIw0rTYUKdTNYQ6wydiNJPBGHdj_EXcI9NLiaupNkehfdzvg_Vk5Kx1BWIZC2HU-k17QanDwGn--qh5rTynNZN_Ent',
  'sAy-B_8K6AnctkQtoiju5ZhaZloRdGc-pwhQx-pnjdQ69meCFJqCxVmkG1Sx7ikf9i5xo5qqnhpI-JdmyijWH-nT9e70W0m7',
  '_2Ca9xe7rP3GNSmpWHN0DGgaiy9xmD_QHVDgI4iZw0RcTCncByqEE6bWh02bGgI9dImagXReUD1haYlyWSRyA1b6dG1jasR5',
  'CTLXU3UA58kZBBlKTgqFdyUBoahginN8uoi6DSRS67eAhkkKdFHgvdjzoIoNbPCKbe9HRPpJv9FKHdntyLR7AP0_SQm7kfcM',
  'YwCxeF5ZHC4TzvyCthzi0oN-dNkCtttTcLk01ql1fnzpWEkryc1CPpWJHpcPTMa1KIaQILNkFo34unepPaUP7IWQO1J5axEk',
  '_fRGZojj1CB5d9KcCEG7VeiLKKzQlx46GX5tO2uOTB6Plt4dtovyy1k8ch8S0KI2I3A43CJd-qVIKYIKmlKD8P-VVTN_Ayon',
  'mMRcxAdiW4hwk3RBlO7VkPCDKkF1m47Hs6MqYoOseKUAiBg1on9PR2ieDcjMNSq7aSk-MsaCjFlwkjOuPpzoSAud6jGD17Um',
  's_J1estHGgWR7p-gYmBqYWIIX4aHd7yOcdDNTNuMt_Jm7dcWtpaAyJ02AJeYfUcrhrnk3FsgBFObDhgrWwXeXLTAtpPiN27u',
  '6VrrHeLUD0WxeAnpl_-rrBenzUymF5nO6hPGh84XQDtBE-hLUg7pbQcZ44Qyhd0PFLnhhoyuOpcojDCzLFF_xyYq7UdKNRSE',
  'rFdyG6fcKOorxYC30iwURLQ_k3YwumIzY0MqD6TdS-z2JjApIB7W7rC7mKmgFzJQr3j0DmaQKyeSAHzmL50JYw5_qGId9pYD',
  'GtA0VqD9Rhuuo_rcpL3hurA0e9RLhcGBU67hhFesBwgC9tATabPBwedmq3vwvSn3_HH0lY-EtERcTb3TRQNMrzEZWic_Ryqw',
  'Je2Mj0BsTIBj7lZwAQh4rqPWTyY9-tcpfISY5b3nQ7JlzIRxFlQv05u9XHycYPbPvtwPyCbukuXQPpWBK4izHrPlNdsLSCp_',
  '7jFt5GMWWRecZ2gIYRsrIkrgfgbrO5bMETFR3JD4RrRzmjI06HxQsjYP0mDTJAWBwoKLuD0gxs_b_EtnRg1-l1C2QlwkXFxQ',
  'TBhJor1HViKUwonxSvNyra2x4R2_0G9vMADabR-w2hzfeEpNn4bBQGTmLuowEKTPkLtQLJHYQ9rEzvVzn19Ue0ptNpYCK-ib',
  'CGkHoRDDmlb_cwCzRDsVCQPKG6LHpr8QkY0Fnn-qYyicIvPGJq80-xEvSax01CrAOPp2aFQi4i5b9G0acl5xE7SsYBaQCCuu',
  'z_F3pNQTJjbDPJBipKuxbW2f24FTdiVrNwYOJi-jS3mQytnRXWQyUbEIkLZvysLCXNDKiCo-g3Oxx-s58GlRQ9fIQhr5kCNc',
  'Q1r1WTqgeW-2mjYxjkIvw_LJKRZENdeQXu7Gsz972dRw2wcdckOZE86Jocy3ENvpiAVX0LqIIgCsLtNtofB6ROPcPC3GbsFn',
  'y2kMo6q2xQ5CmbOkyUlpr9WqSVJ-FvBu_wCEeElv_NNGL93kv4UAWdbmKVVCULV_u706O2keXia2obdSi02yztTbUH8yNOe7',
  'MMxSoK1-a3FMfCy5fX2FbIqUpgV4yFuTc_4gn2PQWKegp5gmdwKyACxOmfxVELeiZ4fk3oRoyapJD93sVZb5LhRPwxi53uTn',
  '6JMoV_GmnxVNYEXIIJu82ANfD7tTtEtEcUrSUyu2NS0i5x_c06Uj1LzNfm7uM5MxtnOk7I2679Gt7fvhQnQaAzrw9u_Symoi',
  'Gb0BUvKss6bxFwOyxuuExZ2YOYQ6lf4asuS61Qg016ibIFXhi-nYvYtp-J7exVfxwjAoJERQkr3mjn1IBL4vLO7jQqbI7os3',
  'yfyTmDRv0U3W5ZWpWgQpwyxrojdmuIFd3Xqc11t069xdsL-iXxWU7C5pTjB4izsaM5iOo5WWcFf9SocLKyzx3DyrGm96F5xq',
  'D8T3tDo4ny1YfbMluZZiJW5bUw8lcN1h9jREmU-P8FbpsCzFDluJApWYGAfZ65s6ggEh8CLxPBqAkL27d5sB6WHLQBJr1R8m',
  'o8QczXRrpQFLFTAJI0cK199VtKsGvlqEG0cbohkhjjEvbjB6QGZSbyQtfIFFT1rauY6wRBI7O6f_UBphrp0exs3HM0MzzYQ3',
  '7TGWHVZgDUO6QXE_8pI1uRDXLxf_Ym9wzOhuWFGzSi0yGmF9PyqJ2cbdWRO_AcVeAUalrLBe-rwC6flBoVDfZuC07izOZ-m3',
  'YzGyovn53DcJCPCvaZBa4Uq6JLUgeU9Lq-F0HV7Mqf0NwQfcirkC9yIJhzhv_iE3fflVXXUhjhJAVQr6f2sCBr2a8d690ykQ',
  'ypC37z3PULOqbKQatPkCms9tGxmAcVxJWchrxcdLDkA9stYYhJ23FK7JoDPbxt4JGAptg4BQwtfR-aqBwsU1kLm4Ia2_b5bd',
  '6SdXd_hPkPBz_qOeSyqjaJh7hPXNQqrDe2LPb6MwjsEirFBjaNG37tEocoKfB1j5YjMd-Y93x9whUqIsl7ntBr2T-8fXuW5N',
  '-5PytxWj8xLg0FxN2JJLrC7RgLRIcLbAdqMIHc7TJiv5rXOdPzYob36fCtKCvV-O8rjHb2hK95CVOOjvZD81OGmZpLH64caW',
  'SrdL5wfXMztIxOdEfr6H8A9tMHiZbQPuxOEbZeHqeC0eG6eYDL1en7fBa5F48ZObHVbuj3qqvkWFv7hZVs2Ve-EqBRCcv9p2',
  'ysIFKhBtXystHAdpFLdrHy_WlJRsGn0Au6Wn98NPH6Ey0c2mWiJmcPLE1pPyGmyAwYnIs3ZVCXtWJwmjH0HzRlAmgqzq8ByH',
  'dC6YLjyhIwho9Tp1bSJNUVKENazkWPH-KxUndn3B6QV5wyQ0y1tfSVdgxgny-vjlvJ2YNDN8gt_tFdWhQAAwL8Vmr6479076',
  'uFitprKU',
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

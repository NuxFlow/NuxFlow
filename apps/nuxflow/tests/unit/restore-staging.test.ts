import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { pruneRestoreStaging, RESTORE_SIZE_HEADER, RESTORE_UPLOAD_HEADER, stagedRestoreKey, stageRestoreUpload } from '../../server/utils/restore-staging'

class FakeFixedLengthStream extends TransformStream<Uint8Array, Uint8Array> {
  constructor(_length: number) { super() }
}

function fakeBucket() {
  const objects = new Map<string, { bytes: Uint8Array; uploaded: Date }>()
  return {
    objects,
    async put(key: string, body: ReadableStream<Uint8Array>) {
      const bytes = new Uint8Array(await new Response(body).arrayBuffer())
      objects.set(key, { bytes, uploaded: new Date() })
    },
    async delete(keys: string | string[]) {
      for (const k of Array.isArray(keys) ? keys : [keys]) objects.delete(k)
    },
    async list({ prefix }: { prefix: string }) {
      return { objects: [...objects].filter(([k]) => k.startsWith(prefix)).map(([key, o]) => ({ key, uploaded: o.uploaded })), truncated: false }
    },
  }
}

const upload = (headers: Record<string, string>, path = '/api/v1/restore', body = 'PK-zip-bytes') => new Request(`https://site.test${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/octet-stream', 'content-length': String(body.length), cookie: 's=1', ...headers },
  body,
})

describe('stageRestoreUpload (QA BUG-054)', () => {
  beforeEach(() => { (globalThis as Record<string, unknown>).FixedLengthStream = FakeFixedLengthStream })
  afterEach(() => { delete (globalThis as Record<string, unknown>).FixedLengthStream })

  it('streams a raw backup into R2 and hands on a bodyless request naming it', async () => {
    const bucket = fakeBucket()
    const { request, cleanup } = await stageRestoreUpload(upload({}), { MEDIA_BUCKET: bucket as unknown as R2Bucket })
    const key = request.headers.get(RESTORE_UPLOAD_HEADER)
    expect(stagedRestoreKey(key)).toBe(key)
    expect(request.headers.get(RESTORE_SIZE_HEADER)).toBe('12')
    expect(request.body).toBeNull()
    expect(new TextDecoder().decode(bucket.objects.get(key!)!.bytes)).toBe('PK-zip-bytes')
    await cleanup!()
    expect(bucket.objects.size).toBe(0)
  })

  it('removes a forged staging header from every request', async () => {
    const forged = { [RESTORE_UPLOAD_HEADER]: '_private/_restore-staging/01ARZ3NDEKTSV4RRFFQ69G5FAV.upload', [RESTORE_SIZE_HEADER]: '9' }
    const other = await stageRestoreUpload(upload(forged, '/api/v1/content'), { MEDIA_BUCKET: fakeBucket() as unknown as R2Bucket })
    expect(other.request.headers.has(RESTORE_UPLOAD_HEADER)).toBe(false)
    expect(other.cleanup).toBeUndefined()
    const noBucket = await stageRestoreUpload(upload(forged), undefined)
    expect(noBucket.request.headers.has(RESTORE_UPLOAD_HEADER)).toBe(false)
    expect(noBucket.request.headers.has(RESTORE_SIZE_HEADER)).toBe(false)
  })

  it('stages nothing for a caller with no cookie or API key, or a form upload', async () => {
    const bucket = fakeBucket()
    const anon = new Request('https://site.test/api/v1/restore', { method: 'POST', headers: { 'content-type': 'application/zip', 'content-length': '2' }, body: 'PK' })
    expect((await stageRestoreUpload(anon, { MEDIA_BUCKET: bucket as unknown as R2Bucket })).cleanup).toBeUndefined()
    expect((await stageRestoreUpload(upload({ 'content-type': 'multipart/form-data; boundary=x' }), { MEDIA_BUCKET: bucket as unknown as R2Bucket })).cleanup).toBeUndefined()
    expect(bucket.objects.size).toBe(0)
  })

  it('only trusts keys shaped like the ones it makes', () => {
    expect(stagedRestoreKey('site-1/photo.jpg')).toBeNull()
    expect(stagedRestoreKey('_private/_restore-staging/../x.upload')).toBeNull()
    expect(stagedRestoreKey(null)).toBeNull()
  })

  it('prunes staged uploads over a day old', async () => {
    const bucket = fakeBucket()
    bucket.objects.set('_private/_restore-staging/A.upload', { bytes: new Uint8Array(), uploaded: new Date(Date.now() - 2 * 86_400_000) })
    bucket.objects.set('_private/_restore-staging/B.upload', { bytes: new Uint8Array(), uploaded: new Date() })
    expect(await pruneRestoreStaging(bucket as unknown as R2Bucket)).toBe(1)
    expect([...bucket.objects.keys()]).toEqual(['_private/_restore-staging/B.upload'])
  })
})

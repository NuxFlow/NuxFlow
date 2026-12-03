/**
 * Integration tests for automatic scheduled backups, manual snapshot creation,
 * retention pruning, download, deletion, and the nightly scheduled-backups task.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest'
import type { H3Event } from 'h3'
import { unzipSync } from 'fflate'
import { and, eq } from 'drizzle-orm'
import { siteSettings } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole } from '../helpers/seed'
import type { BackupScheduleResponse, BackupSnapshotEntry } from '../../shared/lib/backup-schedule-types'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const r2Store = new Map<string, Uint8Array>()
const fakeR2 = {
  put: vi.fn(async (key: string, value: Uint8Array) => {
    r2Store.set(key, new Uint8Array(value))
  }),
  get: vi.fn(async (key: string) => {
    const bytes = r2Store.get(key)
    if (!bytes) return null
    return {
      body: new ReadableStream({
        start(controller) {
          controller.enqueue(bytes)
          controller.close()
        },
      }),
    }
  }),
  delete: vi.fn(async (keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys]) {
      r2Store.delete(key)
    }
  }),
}

const { default: getScheduleHandler } = await import('../../server/api/v1/backup/schedule.get')
const { default: putScheduleHandler } = await import('../../server/api/v1/backup/schedule.put')
const { default: createSnapshotHandler } = await import('../../server/api/v1/backup/snapshots/index.post')
const { default: deleteSnapshotHandler } = await import('../../server/api/v1/backup/snapshots/[id].delete')
const { default: downloadSnapshotHandler } = await import('../../server/api/v1/backup/snapshots/[id].get')
const { runScheduledBackups } = await import('../../server/scheduled/scheduled-backups')
const { BACKUP_SNAPSHOTS_KEY } = await import('../../server/utils/backup-schedule')

type Handler = (e: H3Event) => Promise<unknown>

const SITE = 'site-backup-sched'
let adminId: string
let editorId: string

function ev(userId: string, opts: { body?: unknown; params?: Record<string, string>; withR2?: boolean } = {}) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: userId, name: 'U', email: 'u@backup.test' } },
    body: opts.body,
    params: opts.params,
    env: opts.withR2 === false ? {} : { MEDIA_BUCKET: fakeR2 },
  }) as unknown as H3Event
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SITE, name: 'Backup Test', domain: 'backup-sched.test' })
  adminId = await seedUser(db, { name: 'Admin', email: 'admin@backup.test' })
  editorId = await seedUser(db, { name: 'Editor', email: 'editor@backup.test' })
  await seedRole(db, adminId, SITE, 'admin')
  await seedRole(db, editorId, SITE, 'editor')
  ;(globalThis as unknown as { __env__?: Record<string, unknown> }).__env__ = { MEDIA_BUCKET: fakeR2 }
})

afterAll(async () => {
  delete (globalThis as unknown as { __env__?: Record<string, unknown> }).__env__
  await teardownTestDb()
})

beforeEach(() => {
  r2Store.clear()
  vi.clearAllMocks()
})

describe('Automatic backups API and scheduled task', () => {
  it('requires admin role', async () => {
    await expect((getScheduleHandler as Handler)(ev(editorId))).rejects.toMatchObject({ statusCode: 403 })
    await expect((createSnapshotHandler as Handler)(ev(editorId))).rejects.toMatchObject({ statusCode: 403 })
  })

  it('saves schedule, runs nightly backup, enforces retention count, and allows manual snapshot + delete', async () => {
    // Enable daily schedule keeping at most 2 snapshots
    await (putScheduleHandler as Handler)(ev(adminId, {
      body: { enabled: true, frequency: 'daily', dayOfWeek: 0, retentionCount: 2 },
    }))

    // Nightly scheduled run creates a valid .zip containing backup.json
    const run1 = await runScheduledBackups(new Date('2026-11-26T03:00:00.000Z'))
    expect(run1.created).toEqual([SITE])
    expect(run1.failed).toEqual([])
    expect(r2Store.size).toBe(1)

    const storedBytes = [...r2Store.values()][0]!
    const unzipped = unzipSync(storedBytes)
    expect(unzipped['backup.json']).toBeDefined()

    // Running again 1 hour later skips (already ran within 20h)
    const run2 = await runScheduledBackups(new Date('2026-11-26T04:00:00.000Z'))
    expect(run2.created).toEqual([])

    // Create 2 manual snapshots -> retentionCount=2 prunes the oldest from R2 + list
    const m1 = await (createSnapshotHandler as Handler)(ev(adminId)) as { snapshot: BackupSnapshotEntry }
    const m2 = await (createSnapshotHandler as Handler)(ev(adminId)) as { snapshot: BackupSnapshotEntry }
    expect(m1.snapshot.trigger).toBe('manual')
    expect(m2.snapshot.trigger).toBe('manual')

    const state = await (getScheduleHandler as Handler)(ev(adminId)) as BackupScheduleResponse
    expect(state.r2Configured).toBe(true)
    expect(state.snapshots).toHaveLength(2)
    expect(state.snapshots.map(s => s.id)).toEqual([m2.snapshot.id, m1.snapshot.id])
    expect(r2Store.size).toBe(2)

    // Delete one snapshot
    await (deleteSnapshotHandler as Handler)(ev(adminId, { params: { id: m1.snapshot.id } }))
    const afterDelete = await (getScheduleHandler as Handler)(ev(adminId)) as BackupScheduleResponse
    expect(afterDelete.snapshots).toHaveLength(1)
    expect(r2Store.size).toBe(1)
  })
})

describe('GET /api/v1/backup/snapshots/:id (download)', () => {
  async function readAll(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
    const chunks: Uint8Array[] = []
    const reader = stream.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
    }
    const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0))
    let at = 0
    for (const c of chunks) { out.set(c, at); at += c.length }
    return out
  }

  it('streams the stored zip as an attachment to admins only', async () => {
    const { snapshot } = await (createSnapshotHandler as Handler)(ev(adminId)) as { snapshot: BackupSnapshotEntry }
    await expect((downloadSnapshotHandler as Handler)(ev(editorId, { params: { id: snapshot.id } }))).rejects.toMatchObject({ statusCode: 403 })

    const e = ev(adminId, { params: { id: snapshot.id } }) as unknown as H3Event & { _responseHeaders: Record<string, string> }
    const body = await (downloadSnapshotHandler as Handler)(e) as ReadableStream<Uint8Array>
    const bytes = await readAll(body)
    expect(unzipSync(bytes)['backup.json']).toBeDefined()
    const headers = Object.fromEntries(Object.entries(e._responseHeaders).map(([k, v]) => [k.toLowerCase(), v]))
    expect(headers['content-type']).toBe('application/zip')
    expect(headers['content-disposition']).toContain(`filename="${snapshot.filename}"`)
  })

  it("404s for an unknown id and when the file has gone from storage", async () => {
    await expect((downloadSnapshotHandler as Handler)(ev(adminId, { params: { id: 'nope' } }))).rejects.toMatchObject({ statusCode: 404 })
    const { snapshot } = await (createSnapshotHandler as Handler)(ev(adminId)) as { snapshot: BackupSnapshotEntry }
    r2Store.clear()
    await expect((downloadSnapshotHandler as Handler)(ev(adminId, { params: { id: snapshot.id } }))).rejects.toMatchObject({ statusCode: 404 })
  })

  it("never serves a listed key outside this site's own backups folder", async () => {
    const db = getCurrentTestDb()
    const forged = [{ id: 'forged', filename: 'x.zip', r2Key: '_private/other-site/backups/x.zip', size: 1, createdAt: new Date().toISOString(), trigger: 'manual' }]
    await db.delete(siteSettings).where(and(eq(siteSettings.siteId, SITE), eq(siteSettings.key, BACKUP_SNAPSHOTS_KEY)))
    await db.insert(siteSettings).values({ id: 'forged-snapshots', siteId: SITE, key: BACKUP_SNAPSHOTS_KEY, value: forged })
    r2Store.set('_private/other-site/backups/x.zip', new Uint8Array([1]))
    await expect((downloadSnapshotHandler as Handler)(ev(adminId, { params: { id: 'forged' } }))).rejects.toMatchObject({ statusCode: 404 })
    expect(fakeR2.get).not.toHaveBeenCalled()
  })
})

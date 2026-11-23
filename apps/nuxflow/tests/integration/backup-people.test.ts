/**
 * What a backup carries about people and organisation (audit 2026-11-22, theme I):
 * authors, scheduled dates and created dates on content, comments (with replies), inbox
 * addresses and media library folders — exported by buildBackup() and restored by
 * applyBackup() / the restore route's folder resolver.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { comments, contentItems, mailboxes, mediaFolders } from '@nuxflow/db/schema'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole, seedContentType, seedContentItem, seedMedia, seedMediaFolder } from '../helpers/seed'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

const { buildBackup, applyBackup } = await import('../../server/utils/backup')
const { mediaFolderResolver } = await import('../../server/utils/backup-restore/restore-media-folders')

const SOURCE = 'site-people-src'
const TARGET = 'site-people-dst'
const SCHEDULED_AT = '2099-01-05T09:00:00.000Z'
const CREATED_AT = '2024-03-01 10:00:00'

let editorId: string
let restorerId: string
let memberId: string

function eventFor(siteId: string) {
  return createMockEvent({ siteId }) as unknown as H3Event
}

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()
  await seedSite(db, { id: SOURCE, domain: 'people-src.localhost' })
  await seedSite(db, { id: TARGET, domain: 'people-dst.localhost' })
  editorId = await seedUser(db, { email: 'editor@people.test', name: 'Edith Editor' })
  restorerId = await seedUser(db, { email: 'admin@people.test', name: 'Ada Admin' })
  memberId = await seedUser(db, { email: 'member@people.test', name: 'Mo Member' })
  const stranger = await seedUser(db, { email: 'stranger@people.test', name: 'Stan Stranger' })
  await seedRole(db, editorId, SOURCE, 'editor')
  await seedRole(db, stranger, SOURCE, 'author')
  await seedRole(db, memberId, SOURCE, 'member')
  // On the target the editor is on the team and the member is a member; the stranger isn't there.
  await seedRole(db, editorId, TARGET, 'editor')
  await seedRole(db, restorerId, TARGET, 'admin')
  await seedRole(db, memberId, TARGET, 'member')

  const postType = await seedContentType(db, SOURCE, { slug: 'post', name: 'Posts', singularName: 'Post' })
  await seedContentType(db, TARGET, { slug: 'post', name: 'Posts', singularName: 'Post' })
  const post = await seedContentItem(db, SOURCE, postType, {
    slug: 'later', title: 'Later', status: 'scheduled', scheduledAt: SCHEDULED_AT, authorId: editorId, createdAt: CREATED_AT,
  })
  await seedContentItem(db, SOURCE, postType, { slug: 'by-stranger', title: 'By a stranger', status: 'draft', authorId: stranger })

  const first = 'cmt-first'
  await db.insert(comments).values([
    { id: first, siteId: SOURCE, itemId: post, guestName: 'Gail Guest', guestEmail: 'gail@example.com', body: 'First!', status: 'approved', createdAt: '2024-03-02 10:00:00' },
    { id: 'cmt-reply', siteId: SOURCE, itemId: post, authorId: memberId, parentId: first, body: 'A reply', status: 'approved', createdAt: '2024-03-02 11:00:00' },
    { id: 'cmt-spam', siteId: SOURCE, itemId: post, guestName: 'Spammer', body: 'Buy now', status: 'spam', createdAt: '2024-03-02 12:00:00' },
  ])

  await db.insert(mailboxes).values([
    { id: 'mb-hello', siteId: SOURCE, localPart: 'hello', name: 'Hello', kind: 'inbox', forwardTo: 'me@example.com' },
    { id: 'mb-post', siteId: SOURCE, localPart: 'post-abcdefabcdefabcdefabcdef', name: 'Post', kind: 'post', userId: editorId },
  ])

  const parent = await seedMediaFolder(db, SOURCE, { name: 'Weddings' })
  const child = await seedMediaFolder(db, SOURCE, { name: '2024', parentId: parent })
  await seedMedia(db, SOURCE, { originalName: 'kiss.jpg', folderId: child })
})

afterAll(teardownTestDb)

describe('backup: people and organisation', () => {
  it('exports authors by email, schedule and created dates, comments without spam, inbox addresses and folder paths', async () => {
    const backup = await buildBackup(eventFor(SOURCE), SOURCE)
    const later = backup.content.find(i => i.slug === 'later')!
    expect(later).toMatchObject({ authorEmail: 'editor@people.test', scheduledAt: SCHEDULED_AT, createdAt: CREATED_AT })
    expect(backup.comments?.map(c => c.body)).toEqual(['First!', 'A reply'])
    expect(backup.comments?.[1]).toMatchObject({ parentKey: 'cmt-first', authorEmail: 'member@people.test', name: 'Mo Member' })
    expect(backup.mailboxes?.map(m => m.localPart)).toEqual(['hello'])
    expect(backup.media.find(m => m.originalName === 'kiss.jpg')?.folderPath).toEqual(['Weddings', '2024'])
  })

  it('restores authors, the schedule, comments with their reply, and inbox addresses', async () => {
    const db = getCurrentTestDb()
    const backup = await buildBackup(eventFor(SOURCE), SOURCE)
    const result = await applyBackup(eventFor(TARGET), TARGET, backup, {
      what: ['content', 'settings'], conflictMode: 'skip', authorId: restorerId,
    })

    const later = await db.query.contentItems.findFirst({ where: and(eq(contentItems.siteId, TARGET), eq(contentItems.slug, 'later')) })
    expect(later).toMatchObject({ authorId: editorId, status: 'scheduled', scheduledAt: SCHEDULED_AT, createdAt: CREATED_AT })
    // The stranger isn't on this site's team: the item stays editable by whoever restored it.
    const orphan = await db.query.contentItems.findFirst({ where: and(eq(contentItems.siteId, TARGET), eq(contentItems.slug, 'by-stranger')) })
    expect(orphan?.authorId).toBe(restorerId)

    const restored = await db.query.comments.findMany({ where: eq(comments.siteId, TARGET) })
    expect(result.comments).toMatchObject({ created: 2 })
    const first = restored.find(c => c.body === 'First!')!
    const reply = restored.find(c => c.body === 'A reply')!
    expect(first).toMatchObject({ itemId: later!.id, guestName: 'Gail Guest', guestEmail: 'gail@example.com', authorId: null })
    expect(reply).toMatchObject({ parentId: first.id, authorId: memberId, guestName: null })

    const boxes = await db.query.mailboxes.findMany({ where: eq(mailboxes.siteId, TARGET) })
    expect(boxes.map(b => [b.localPart, b.forwardTo])).toEqual([['hello', 'me@example.com']])
  })

  it('does not add the comments twice when the same backup is restored again over the items', async () => {
    const db = getCurrentTestDb()
    const backup = await buildBackup(eventFor(SOURCE), SOURCE)
    await applyBackup(eventFor(TARGET), TARGET, backup, { what: ['content'], conflictMode: 'overwrite', authorId: restorerId })
    const restored = await db.query.comments.findMany({ where: eq(comments.siteId, TARGET) })
    expect(restored).toHaveLength(2)
  })

  it('turns a scheduled item with no date (older backups) into a draft, and an unknown status into a draft', async () => {
    const db = getCurrentTestDb()
    const backup = await buildBackup(eventFor(SOURCE), SOURCE)
    const later = backup.content.find(i => i.slug === 'later')!
    backup.content = [
      { ...later, slug: 'old-scheduled', scheduledAt: undefined },
      { ...later, slug: 'odd-status', status: 'live-now' },
    ]
    backup.comments = []
    await applyBackup(eventFor(TARGET), TARGET, backup, { what: ['content'], conflictMode: 'skip' })
    const rows = await db.query.contentItems.findMany({ where: eq(contentItems.siteId, TARGET) })
    expect(rows.find(r => r.slug === 'old-scheduled')?.status).toBe('draft')
    expect(rows.find(r => r.slug === 'odd-status')?.status).toBe('draft')
  })

  it('finds or creates media folders by path', async () => {
    const db = getCurrentTestDb()
    const folderFor = await mediaFolderResolver(db, TARGET)
    const a = await folderFor(['Weddings', '2024'])
    const again = await folderFor(['Weddings', '2024'])
    expect(again).toBe(a)
    expect(await folderFor([])).toBeNull()
    const rows = await db.query.mediaFolders.findMany({ where: eq(mediaFolders.siteId, TARGET) })
    expect(rows.map(r => r.name).sort()).toEqual(['2024', 'Weddings'])
    expect(rows.find(r => r.name === '2024')?.parentId).toBe(rows.find(r => r.name === 'Weddings')?.id)
  })
})

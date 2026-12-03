// ── Authors, comments and inbox addresses restore ─────────────────────────────
import { z } from 'zod'
import { and, eq, inArray } from 'drizzle-orm'
import type { BatchItem } from 'drizzle-orm/batch'
import { ulid } from 'ulid'
import { comments, contentItems, mailboxes, userSiteRoles } from '@nuxflow/db/schema'
import { isTeamRole } from '@nuxflow/db/roles'
import type { Db } from '../db'
import { MAX_BACKUP_COMMENTS, addRestoreWarning, type NuxFlowBackup, type RestoreOptions, type RestoreResult } from './types'
import type { WrittenItem } from './restore-content'
import { IN_LIST_CHUNK } from '../db-helpers'
import { chunk } from '../../../shared/lib/array'
import { isValidMailboxLocalPart } from '../inbox'
import { SYSTEM_MAILBOX_LOCAL_PARTS } from '../inbound-email'

const isEmail = (value: string) => z.email().max(254).safeParse(value).success
// A comment row binds 10 parameters, so 9 rows stay under D1's 100 per statement.
const COMMENT_ROWS_PER_INSERT = 9
const STATEMENTS_PER_BATCH = 100

/** This site's people by lower-cased email, with their role (after restoreUsers()). */
async function siteRolesByEmail(db: Db, siteId: string): Promise<Map<string, { userId: string; role: string }>> {
  const rows = await db.query.userSiteRoles.findMany({
    where: eq(userSiteRoles.siteId, siteId),
    columns: { userId: true, role: true },
    with: { user: { columns: { email: true } } },
  })
  const out = new Map<string, { userId: string; role: string }>()
  for (const r of rows) if (r.user) out.set(r.user.email.toLowerCase(), { userId: r.userId, role: r.role })
  return out
}

async function runInBatches(db: Db, statements: BatchItem<'sqlite'>[]): Promise<void> {
  for (const part of chunk(statements, STATEMENTS_PER_BATCH)) {
    await db.batch(part as [BatchItem<'sqlite'>, ...BatchItem<'sqlite'>[]])
  }
}

/**
 * Gives each restored item back to its author: the team member here with the backup's
 * author email (users are restored after content, so this runs after them). An item whose
 * author isn't on the team keeps the restorer as author (`opts.authorId`), so someone can
 * always edit it. Only items the restore created or overwrote are touched.
 */
export async function restoreAuthors(
  db: Db,
  siteId: string,
  backup: NuxFlowBackup,
  opts: RestoreOptions,
  written: Map<string, WrittenItem>,
): Promise<void> {
  if (!opts.what.includes('content') || !backup.content?.length || !written.size) return
  const people = await siteRolesByEmail(db, siteId)
  const idsByAuthor = new Map<string, string[]>()
  for (const item of backup.content) {
    const target = written.get(item.slug)
    const person = item.authorEmail ? people.get(item.authorEmail.toLowerCase()) : undefined
    if (!target || !person || !isTeamRole(person.role as Parameters<typeof isTeamRole>[0])) continue
    idsByAuthor.set(person.userId, [...(idsByAuthor.get(person.userId) ?? []), target.id])
  }
  const statements: BatchItem<'sqlite'>[] = []
  for (const [authorId, ids] of idsByAuthor) {
    for (const part of chunk(ids, IN_LIST_CHUNK)) {
      statements.push(db.update(contentItems).set({ authorId }).where(and(eq(contentItems.siteId, siteId), inArray(contentItems.id, part))))
    }
  }
  await runInBatches(db, statements)
}

/**
 * Comments on the items the restore created or overwrote. A comment already there (same
 * item, time and text) isn't added twice, so restoring the same backup again is harmless.
 * A commenter with an account on this site is linked to it; anyone else stays a guest.
 */
export async function restoreComments(
  db: Db,
  siteId: string,
  backup: NuxFlowBackup,
  opts: RestoreOptions,
  result: RestoreResult,
  written: Map<string, WrittenItem>,
): Promise<void> {
  if (!opts.what.includes('content') || !backup.comments?.length || !written.size) return
  const counts = { created: 0, skipped: 0 }
  result.comments = counts

  let list = backup.comments.filter(c => written.has(c.itemSlug))
  counts.skipped = backup.comments.length - list.length
  if (list.length > MAX_BACKUP_COMMENTS) {
    counts.skipped += list.length - MAX_BACKUP_COMMENTS
    addRestoreWarning(result, `Only the first ${MAX_BACKUP_COMMENTS} comments were restored.`)
    list = list.slice(0, MAX_BACKUP_COMMENTS)
  }
  if (!list.length) return

  const itemIds = [...new Set(list.map(c => written.get(c.itemSlug)!.id))]
  const existing = new Set<string>()
  for (const part of chunk(itemIds, IN_LIST_CHUNK)) {
    const rows = await db.select({ itemId: comments.itemId, createdAt: comments.createdAt, body: comments.body })
      .from(comments).where(and(eq(comments.siteId, siteId), inArray(comments.itemId, part)))
    for (const r of rows) existing.add(`${r.itemId}\u0000${r.createdAt}\u0000${r.body}`)
  }

  const people = await siteRolesByEmail(db, siteId)
  const newIdByKey = new Map(list.map(c => [c.key, ulid()]))
  const rows: (typeof comments.$inferInsert)[] = []
  for (const c of list) {
    const itemId = written.get(c.itemSlug)!.id
    if (existing.has(`${itemId}\u0000${c.createdAt}\u0000${c.body}`)) {
      counts.skipped++
      continue
    }
    const account = c.authorEmail ? people.get(c.authorEmail.toLowerCase()) : undefined
    const guestEmail = c.guestEmail ?? c.authorEmail
    rows.push({
      id: newIdByKey.get(c.key)!,
      siteId,
      itemId,
      authorId: account?.userId ?? null,
      parentId: c.parentKey ? (newIdByKey.get(c.parentKey) ?? null) : null,
      guestName: account ? null : (c.name ?? 'Guest'),
      guestEmail: account ? null : (guestEmail && isEmail(guestEmail) ? guestEmail : null),
      body: c.body,
      status: c.status,
      createdAt: c.createdAt,
    })
  }
  // A reply whose parent was skipped (already there) answers nothing restored: keep it top-level.
  const inserted = new Set(rows.map(r => r.id))
  for (const r of rows) if (r.parentId && !inserted.has(r.parentId)) r.parentId = null

  await runInBatches(db, chunk(rows, COMMENT_ROWS_PER_INSERT).map(part => db.insert(comments).values(part)))
  counts.created = rows.length
}

/**
 * Inbox addresses, restored with the settings (they're set up like settings). Matched by
 * address: 'overwrite' takes the backup's name, forwarding and switches; otherwise the
 * site's own stay. An address this site couldn't create by hand is skipped.
 */
export async function restoreMailboxes(
  db: Db,
  siteId: string,
  backup: NuxFlowBackup,
  opts: RestoreOptions,
  result: RestoreResult,
): Promise<void> {
  if (!opts.what.includes('settings') || !backup.mailboxes?.length) return
  const counts = { created: 0, updated: 0, skipped: 0 }
  result.mailboxes = counts
  const existing = await db.query.mailboxes.findMany({ where: eq(mailboxes.siteId, siteId), columns: { id: true, localPart: true, kind: true } })
  const byLocal = new Map(existing.map(m => [m.localPart, m]))
  for (const box of backup.mailboxes) {
    const localPart = box.localPart.trim().toLowerCase()
    if (!SYSTEM_MAILBOX_LOCAL_PARTS.has(localPart) && !isValidMailboxLocalPart(localPart)) {
      counts.skipped++
      continue
    }
    const forwardTo = box.forwardTo && isEmail(box.forwardTo) ? box.forwardTo.toLowerCase() : null
    const values = { name: box.name, forwardTo, notify: box.notify, enabled: box.enabled }
    const here = byLocal.get(localPart)
    if (here) {
      // Never turn someone's post-by-email address into an inbox.
      if (opts.conflictMode === 'overwrite' && here.kind === 'inbox') {
        await db.update(mailboxes).set({ ...values, updatedAt: new Date().toISOString() })
          .where(and(eq(mailboxes.id, here.id), eq(mailboxes.siteId, siteId)))
        counts.updated++
      }
      else counts.skipped++
      continue
    }
    const id = ulid()
    await db.insert(mailboxes).values({ id, siteId, localPart, kind: 'inbox', ...values })
    byLocal.set(localPart, { id, localPart, kind: 'inbox' })
    counts.created++
  }
}

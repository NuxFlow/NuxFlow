// ── Teachers and rooms ───────────────────────────────────────────────────────
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { contentItems, eventResources } from '@nuxflow/db/schema'
import type { EventDateChange, EventRecurrence } from '@nuxflow/canvas/events'
import type { Db } from '../db'
import { addRestoreWarning } from './types'
import type { BackupContentItem, NuxFlowBackup, RestoreOptions, RestoreResult } from './types'

/**
 * Teachers and rooms, matched by kind + name (restored with content, since events name
 * them). Runs before the items are relinked to them in restoreItemExtras().
 */
export async function restoreEventResources(
  db: Db,
  siteId: string,
  backup: NuxFlowBackup,
  opts: RestoreOptions,
  result: RestoreResult,
): Promise<void> {
  if (!opts.what.includes('content') || !backup.eventResources?.length) return
  const counts = { created: 0, updated: 0, skipped: 0 }
  const existing = await db.query.eventResources.findMany({ where: eq(eventResources.siteId, siteId), columns: { id: true, kind: true, name: true } })
  const byKey = new Map(existing.map(r => [`${r.kind}:${r.name}`, r.id]))
  for (const r of backup.eventResources) {
    const values = {
      description: r.description,
      imageUrl: r.imageUrl,
      capacity: r.kind === 'room' ? r.capacity : null,
      sortOrder: r.sortOrder,
      isActive: r.isActive,
    }
    const id = byKey.get(`${r.kind}:${r.name}`)
    if (id) {
      if (opts.conflictMode === 'overwrite') {
        await db.update(eventResources).set({ ...values, updatedAt: new Date().toISOString() })
          .where(and(eq(eventResources.id, id), eq(eventResources.siteId, siteId)))
        counts.updated++
      }
      else {
        counts.skipped++
      }
      continue
    }
    const newId = ulid()
    await db.insert(eventResources).values({ id: newId, siteId, kind: r.kind, name: r.name, ...values })
    byKey.set(`${r.kind}:${r.name}`, newId)
    counts.created++
  }
  result.eventResources = counts
}

/**
 * Points a restored event at this site's teacher and room of the same name. Only when the
 * backup says (older backups leave the columns as they are); one that isn't here is left
 * off with a warning.
 */
export async function relinkEventResources(db: Db, siteId: string, item: BackupContentItem, itemId: string, result: RestoreResult): Promise<void> {
  const overrides = item.eventRecurrence?.overrides
  const namedChanges = overrides && Object.values(overrides).some(c => c.teacherName !== undefined || c.roomName !== undefined)
  if (item.eventTeacherName === undefined && item.eventRoomName === undefined && !namedChanges) return
  const found = new Map<string, string | null>()
  const find = async (kind: 'teacher' | 'room', name: string | null | undefined): Promise<string | null> => {
    if (!name) return null
    const key = `${kind}:${name}`
    if (found.has(key)) return found.get(key)!
    const row = await db.query.eventResources.findFirst({
      where: and(eq(eventResources.siteId, siteId), eq(eventResources.kind, kind), eq(eventResources.name, name)),
      columns: { id: true },
    })
    if (!row) addRestoreWarning(result, `"${item.title}" had the ${kind} "${name}", which isn't on this site, so it was left off.`)
    found.set(key, row?.id ?? null)
    return row?.id ?? null
  }
  const set: { eventTeacherId?: string | null; eventRoomId?: string | null; eventRecurrence?: EventRecurrence } = {}
  if (item.eventTeacherName !== undefined) set.eventTeacherId = await find('teacher', item.eventTeacherName)
  if (item.eventRoomName !== undefined) set.eventRoomId = await find('room', item.eventRoomName)
  if (namedChanges && item.eventRecurrence) {
    // Changed dates name their teacher/room too; swap the names for this site's ids.
    const relinked: Record<string, EventDateChange> = {}
    for (const [date, { teacherName, roomName, teacherId: _t, roomId: _r, ...rest }] of Object.entries(overrides!)) {
      relinked[date] = {
        ...rest,
        ...(teacherName !== undefined ? { teacherId: await find('teacher', teacherName) } : {}),
        ...(roomName !== undefined ? { roomId: await find('room', roomName) } : {}),
      }
    }
    set.eventRecurrence = { ...item.eventRecurrence, overrides: relinked }
  }
  await db.update(contentItems).set(set).where(and(eq(contentItems.id, itemId), eq(contentItems.siteId, siteId)))
}

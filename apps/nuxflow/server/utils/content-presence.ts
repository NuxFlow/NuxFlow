// "Someone else is editing this" (content-editor audit F4): the editor tells the server it
// has an item open every PRESENCE_BEAT_MS and gets back whoever else has had it open within
// PRESENCE_FRESH_MS. A notice only — nothing is locked; the version check on save still
// decides what happens if two people save.
import { and, asc, eq, gt, ne } from 'drizzle-orm'
import { contentPresence, users } from '@nuxflow/db/schema'
import type { Db } from './db'
import { PRESENCE_FRESH_MS } from '../../shared/lib/content-presence'

export interface EditingPerson { userId: string; name: string }

/** Marks this person as having the item open now. */
export async function markEditing(db: Db, siteId: string, itemId: string, userId: string): Promise<void> {
  const now = new Date().toISOString()
  await db.insert(contentPresence)
    .values({ itemId, siteId, userId, seenAt: now })
    .onConflictDoUpdate({ target: [contentPresence.itemId, contentPresence.userId], set: { seenAt: now, siteId } })
}

/** This person closed the item (best effort: a closed tab may never say so, and expires instead). */
export async function stopEditing(db: Db, siteId: string, itemId: string, userId: string): Promise<void> {
  await db.delete(contentPresence).where(and(
    eq(contentPresence.siteId, siteId), eq(contentPresence.itemId, itemId), eq(contentPresence.userId, userId),
  ))
}

/** Everyone else with the item open within the last PRESENCE_FRESH_MS, by name. */
export async function othersEditing(db: Db, siteId: string, itemId: string, userId: string): Promise<EditingPerson[]> {
  const since = new Date(Date.now() - PRESENCE_FRESH_MS).toISOString()
  return await db.select({ userId: users.id, name: users.name })
    .from(contentPresence)
    .innerJoin(users, eq(users.id, contentPresence.userId))
    .where(and(
      eq(contentPresence.siteId, siteId),
      eq(contentPresence.itemId, itemId),
      ne(contentPresence.userId, userId),
      gt(contentPresence.seenAt, since),
    ))
    .orderBy(asc(users.name))
}

// The team's internal note on a content item (content-editor audit F13): one shared note,
// shown in the editor only and never public. Saving it changes only the note columns —
// not `version`, so it never collides with the editor's own saves, and never the live page,
// the search index or the cache.
import { and, eq } from 'drizzle-orm'
import type { H3Event } from 'h3'
import { contentItems, users } from '@nuxflow/db/schema'
import type { Db } from './db'
import { roleAtLeast, type Role } from './permissions'
import { writeAuditLog } from './audit'
import { forbidden } from './response'

export const INTERNAL_NOTE_MAX = 4000

/** Editors and above note anything; an author notes their own items. Not in the Trash. */
export function canWriteInternalNote(role: Role, userId: string, item: { authorId: string | null; status: string }): boolean {
  if (item.status === 'trashed') return false
  if (roleAtLeast(role, 'editor')) return true
  return role === 'author' && item.authorId === userId
}

export interface InternalNote {
  text: string
  byName: string | null
  at: string
}

/** The note as the editor shows it, with the name of whoever last wrote it. */
export async function internalNoteForEditor(db: Db, item: { internalNote: string | null; internalNoteBy: string | null; internalNoteAt: string | null }): Promise<InternalNote | null> {
  if (!item.internalNote || !item.internalNoteAt) return null
  const by = item.internalNoteBy
    ? await db.query.users.findFirst({ where: eq(users.id, item.internalNoteBy), columns: { name: true } })
    : null
  return { text: item.internalNote, byName: by?.name ?? null, at: item.internalNoteAt }
}

/** Saves (or, with blank text, clears) the note. The caller has checked the item exists here. */
export async function saveInternalNote(
  event: H3Event,
  db: Db,
  siteId: string,
  item: { id: string; authorId: string | null; status: string; internalNote: string | null; internalNoteBy: string | null; internalNoteAt: string | null },
  userId: string,
  role: Role,
  text: string | null,
): Promise<InternalNote | null> {
  if (!canWriteInternalNote(role, userId, item)) forbidden('Only an editor, or the author of this item, can change its note')
  const note = text?.trim() ? text.trim().slice(0, INTERNAL_NOTE_MAX) : null
  if (note === (item.internalNote ?? null)) return await internalNoteForEditor(db, item)
  const at = new Date().toISOString()
  await db.update(contentItems)
    .set(note ? { internalNote: note, internalNoteBy: userId, internalNoteAt: at } : { internalNote: null, internalNoteBy: null, internalNoteAt: null })
    .where(and(eq(contentItems.id, item.id), eq(contentItems.siteId, siteId)))
  await writeAuditLog(event, userId, { action: note ? 'update_note' : 'clear_note', resource: 'content_item', resourceId: item.id })
  if (!note) return null
  const by = await db.query.users.findFirst({ where: eq(users.id, userId), columns: { name: true } })
  return { text: note, byName: by?.name ?? null, at }
}

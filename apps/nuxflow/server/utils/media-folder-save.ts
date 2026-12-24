import type { H3Event } from 'h3'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { mediaFolders } from '@nuxflow/db/schema'
import type { Db } from './db'
import { buildAuditLogInsert, batchWithAudit } from './audit'
import { conflict, notFound, validationError } from './response'

// Creating, renaming and moving media folders (Admin → Media, and MCP `save_media_folder`).

export type MediaFolderRow = { id: string; parentId: string | null; name: string }

/**
 * The parent must be one of this site's folders, and never the folder itself or one inside
 * it (parent_id has no FK, so a loop would hang every walk up the tree).
 */
function checkParent(folders: MediaFolderRow[], folderId: string | null, parentId: string | null): void {
  if (!parentId) return
  const byId = new Map(folders.map(f => [f.id, f]))
  if (!byId.has(parentId)) throw validationError('That folder no longer exists.')
  let at: string | null = parentId
  for (let i = 0; at && i <= folders.length; i++) {
    if (at === folderId) throw validationError("A folder can't go inside itself or one of its own folders.")
    at = byId.get(at)?.parentId ?? null
  }
}

/** Folder names are unique within the folder they're in (case aside). */
function checkName(folders: MediaFolderRow[], folderId: string | null, parentId: string | null, folderName: string): void {
  const clash = folders.find(f => f.id !== folderId && (f.parentId ?? null) === parentId && f.name.toLowerCase() === folderName.toLowerCase())
  if (clash) throw conflict(`There's already a folder called "${clash.name}" there.`)
}

export async function siteMediaFolders(db: Db, siteId: string): Promise<MediaFolderRow[]> {
  return db.query.mediaFolders.findMany({ where: eq(mediaFolders.siteId, siteId), columns: { id: true, parentId: true, name: true } })
}

export interface MediaFolderInput {
  /** A folder to rename or move; absent = a new folder. */
  id?: string
  name?: string
  /** Inside another folder; null = at the top; undefined = where it is (or the top, for a new one). */
  parentId?: string | null
}

export async function saveMediaFolder(event: H3Event, db: Db, siteId: string, userId: string, input: MediaFolderInput): Promise<{ id: string; name: string; parentId: string | null; created: boolean }> {
  const folders = await siteMediaFolders(db, siteId)

  if (input.id) {
    const folder = folders.find(f => f.id === input.id)
    if (!folder) throw notFound('Folder not found')
    const parentId = input.parentId === undefined ? folder.parentId : input.parentId ?? null
    const newName = input.name ?? folder.name
    checkParent(folders, folder.id, parentId)
    checkName(folders, folder.id, parentId, newName)
    const update = db.update(mediaFolders)
      .set({ name: newName, parentId })
      .where(and(eq(mediaFolders.id, folder.id), eq(mediaFolders.siteId, siteId)))
    await batchWithAudit(db, [update], buildAuditLogInsert(event, userId, {
      action: 'update',
      resource: 'media_folder',
      resourceId: folder.id,
      before: { name: folder.name, parentId: folder.parentId },
      after: { name: newName, parentId },
    }))
    return { id: folder.id, name: newName, parentId, created: false }
  }

  if (!input.name) throw validationError('Give the folder a name.')
  const parentId = input.parentId ?? null
  checkParent(folders, null, parentId)
  checkName(folders, null, parentId, input.name)
  const id = ulid()
  await batchWithAudit(db, [db.insert(mediaFolders).values({ id, siteId, name: input.name, parentId })], buildAuditLogInsert(event, userId, {
    action: 'create',
    resource: 'media_folder',
    resourceId: id,
    after: { name: input.name, parentId },
  }))
  return { id, name: input.name, parentId, created: true }
}

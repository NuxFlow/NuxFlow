// ── Media library folders restore ─────────────────────────────────────────────
import { eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { mediaFolders } from '@nuxflow/db/schema'
import type { Db } from '../db'

/**
 * Finds or creates the folder at a backup file's `folderPath` (names from the top down)
 * and returns its id; null for a file outside any folder. Folders that already exist here
 * with the same name under the same parent are reused, so restoring twice adds nothing.
 */
export async function mediaFolderResolver(db: Db, siteId: string): Promise<(path: string[] | null | undefined) => Promise<string | null>> {
  const rows = await db.query.mediaFolders.findMany({ where: eq(mediaFolders.siteId, siteId), columns: { id: true, parentId: true, name: true } })
  const key = (parentId: string | null, name: string) => `${parentId ?? ''}\u0000${name}`
  const byKey = new Map(rows.map(f => [key(f.parentId, f.name), f.id]))
  return async (path) => {
    let parentId: string | null = null
    for (const name of path ?? []) {
      let id = byKey.get(key(parentId, name))
      if (!id) {
        id = ulid()
        await db.insert(mediaFolders).values({ id, siteId, parentId, name })
        byKey.set(key(parentId, name), id)
      }
      parentId = id
    }
    return parentId
  }
}

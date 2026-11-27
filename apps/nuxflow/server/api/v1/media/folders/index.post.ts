import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { and, eq } from 'drizzle-orm'
import { useDb, type Db } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../../utils/audit'
import { created } from '../../../../utils/response'
import { mediaFolders } from '@nuxflow/db/schema'
import { ulid } from 'ulid'
import { requireSiteId } from '../../../../utils/site-context'

// Creates a folder, or (`action: 'update'`) renames or moves one. One route address for
// both: another typed route tips `nuxt typecheck` into TS2589 (see CLAUDE.md).
const name = z.string().trim().min(1).max(100)
const bodySchema = z.union([
  z.object({
    action: z.literal('create').optional(),
    name,
    /** Inside another folder; null/absent = at the top. */
    parentId: z.string().max(64).nullish(),
  }),
  z.object({
    action: z.literal('update'),
    id: z.string().min(1).max(64),
    name: name.optional(),
    parentId: z.string().max(64).nullish(),
  }),
])

type FolderRow = { id: string; parentId: string | null; name: string }

/**
 * The parent must be one of this site's folders, and never the folder itself or one inside
 * it (parent_id has no FK, so a loop would hang every walk up the tree).
 */
function checkParent(folders: FolderRow[], folderId: string | null, parentId: string | null): void {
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
function checkName(folders: FolderRow[], folderId: string | null, parentId: string | null, folderName: string): void {
  const clash = folders.find(f => f.id !== folderId && (f.parentId ?? null) === parentId && f.name.toLowerCase() === folderName.toLowerCase())
  if (clash) throw conflict(`There's already a folder called "${clash.name}" there.`)
}

async function siteFolders(db: Db, siteId: string): Promise<FolderRow[]> {
  return db.query.mediaFolders.findMany({ where: eq(mediaFolders.siteId, siteId), columns: { id: true, parentId: true, name: true } })
}

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const body = await parseBody(event, bodySchema)
  const folders = await siteFolders(db, siteId)

  if (body.action === 'update') {
    const folder = folders.find(f => f.id === body.id)
    if (!folder) throw notFound('Folder not found')
    const parentId = body.parentId === undefined ? folder.parentId : body.parentId ?? null
    const newName = body.name ?? folder.name
    checkParent(folders, folder.id, parentId)
    checkName(folders, folder.id, parentId, newName)
    const update = db.update(mediaFolders)
      .set({ name: newName, parentId })
      .where(and(eq(mediaFolders.id, folder.id), eq(mediaFolders.siteId, siteId)))
    const auditInsert = buildAuditLogInsert(event, userId, {
      action: 'update',
      resource: 'media_folder',
      resourceId: folder.id,
      before: { name: folder.name, parentId: folder.parentId },
      after: { name: newName, parentId },
    })
    await batchWithAudit(db, [update], auditInsert)
    return { id: folder.id, name: newName, parentId }
  }

  const parentId = body.parentId ?? null
  checkParent(folders, null, parentId)
  checkName(folders, null, parentId, body.name)
  const id = ulid()
  const folderInsert = db.insert(mediaFolders).values({ id, siteId, name: body.name, parentId })

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'create',
    resource: 'media_folder',
    resourceId: id,
    after: { name: body.name, parentId },
  })

  await batchWithAudit(db, [folderInsert], auditInsert)

  return created(event, { id, name: body.name, parentId })
})

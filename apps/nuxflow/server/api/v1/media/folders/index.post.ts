import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { useDb } from '../../../../utils/db'
import { saveMediaFolder } from '../../../../utils/media-folder-save'
import { requireRole } from '../../../../utils/permissions'
import { created } from '../../../../utils/response'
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

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const siteId = requireSiteId(event)
  const body = await parseBody(event, bodySchema)
  const saved = await saveMediaFolder(event, useDb(event), siteId, userId, body.action === 'update'
    ? { id: body.id, name: body.name, parentId: body.parentId }
    : { name: body.name, parentId: body.parentId ?? null })
  const folder = { id: saved.id, name: saved.name, parentId: saved.parentId }
  return saved.created ? created(event, folder) : folder
})

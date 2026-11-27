import { defineEventHandler, getRouterParam } from 'h3'
import { z } from 'zod'
import { and, eq } from 'drizzle-orm'
import { themes } from '@nuxflow/db/schema'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { writeAuditLog } from '../../../../utils/audit'
import { requireSiteId } from '../../../../utils/site-context'

const bodySchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  version: z.string().trim().min(1).max(50).optional(),
  thumbnail: z.string().trim().max(1000).nullable().optional(),
})

/** Updates a theme's metadata (name, version, thumbnail URL). */
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const body = await parseBody(event, bodySchema)

  const existing = await db.query.themes.findFirst({
    where: and(eq(themes.id, id), eq(themes.siteId, siteId)),
  })
  if (!existing) throw notFound('Theme not found')

  const nextSettings = { ...(existing.settings as Record<string, unknown> | null ?? {}) }
  if (body.thumbnail !== undefined) {
    if (body.thumbnail) nextSettings.thumbnail = body.thumbnail
    else delete nextSettings.thumbnail
  }

  await db.update(themes)
    .set({
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.version !== undefined ? { version: body.version } : {}),
      ...(body.thumbnail !== undefined ? { settings: Object.keys(nextSettings).length ? nextSettings : null } : {}),
    })
    .where(and(eq(themes.id, id), eq(themes.siteId, siteId)))

  await writeAuditLog(event, userId, {
    action: 'update',
    resource: 'theme',
    resourceId: id,
    after: body,
  })

  return { ok: true }
})

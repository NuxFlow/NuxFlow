import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { eq, sql } from 'drizzle-orm'
import { users } from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'
import { writeAuditLog } from '../../../utils/audit'
import { waitUntil } from '../../../utils/cf-env'
import { purgeAllPublicPages } from '../../../utils/edge-cache'
import { isSiteTeamMember } from '../../../utils/permissions'

// The signed-in person's own profile: name, photo, a short bio and a website — shown with the
// posts they write. Accounts are global, so this is the same on every site. The email
// address is not changed here: it's the sign-in identity, changed through Better Auth's
// changeEmail (a link to the new address).

const httpsUrl = z.string().trim().max(500).refine((v) => {
  try {
    return new URL(v).protocol === 'https:'
  }
  catch { return false }
}, 'Use a full https:// address')

const bodySchema = z.object({
  name: z.string().trim().min(1, 'Enter your name').max(100).optional(),
  // An uploaded media file on this site, or an https address.
  image: z.union([z.literal(''), z.string().trim().max(2048).regex(/^\/_nuxflow\/media\/[\w./-]+$/), httpsUrl]).nullish(),
  phone: z.string().trim().max(40).nullish(),
  bio: z.string().trim().max(500).nullish(),
  website: z.union([z.literal(''), httpsUrl]).nullish(),
})

export default defineEventHandler(async (event) => {
  const { user } = await requireAccountSession(event)
  const body = await parseBody(event, bodySchema)
  const db = useDb(event)

  const changes = {
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.image !== undefined ? { image: body.image || null } : {}),
    ...(body.phone !== undefined ? { phone: body.phone || null } : {}),
    ...(body.bio !== undefined ? { bio: body.bio || null } : {}),
    ...(body.website !== undefined ? { website: body.website || null } : {}),
  }
  if (!Object.keys(changes).length) return { success: true }

  await db.update(users).set({ ...changes, updatedAt: sql`(datetime('now'))` }).where(eq(users.id, user.id))
  if (event.context.siteId) await writeAuditLog(event, user.id, { action: 'update_profile', resource: 'user', resourceId: user.id, after: Object.keys(changes) })

  // Their name and photo are on every page they wrote (cached whole): start this site's
  // cache afresh when they're part of its team.
  if (event.context.siteId && await isSiteTeamMember(event)) {
    const siteId = event.context.siteId
    waitUntil(event, purgeAllPublicPages(event, siteId).catch(err => console.error('[account] Purge after profile change failed:', err)))
  }
  return { success: true }
})

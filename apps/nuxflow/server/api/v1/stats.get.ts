import { defineEventHandler } from 'h3'
import { useDb } from '../../utils/db'
import { requireAuth } from '../../utils/permissions'
import { contentItems, media, formSubmissions, userSiteRoles } from '@nuxflow/db/schema'
import { and, eq, count, isNull, ne } from 'drizzle-orm'
import { requireSiteId } from '../../utils/site-context'

export default defineEventHandler(async (event) => {
  await requireAuth(event)
  const db = useDb(event)
  const siteId = requireSiteId(event)

  const [[pages], [mediaFiles], [submissions], [users]] = await Promise.all([
    // Each piece of content once: translations aren't counted again.
    db.select({ value: count() }).from(contentItems)
      .where(and(eq(contentItems.siteId, siteId), eq(contentItems.status, 'published'), isNull(contentItems.sourceItemId))),
    db.select({ value: count() }).from(media)
      .where(eq(media.siteId, siteId)),
    db.select({ value: count() }).from(formSubmissions)
      .where(and(eq(formSubmissions.siteId, siteId), eq(formSubmissions.status, 'new'))),
    // The team, not visitors who signed up (members).
    db.select({ value: count() }).from(userSiteRoles)
      .where(and(eq(userSiteRoles.siteId, siteId), ne(userSiteRoles.role, 'member'))),
  ])

  return {
    publishedPages: pages?.value ?? 0,
    mediaFiles: mediaFiles?.value ?? 0,
    newSubmissions: submissions?.value ?? 0,
    users: users?.value ?? 0,
  }
})

import { defineEventHandler } from 'h3'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { redirects } from '@nuxflow/db/schema'
import { eq, desc } from 'drizzle-orm'
import { requireSiteId } from '../../../utils/site-context'
import { listNotFoundLogs } from '../../../utils/not-found-log'
import type { AdminRedirect, NotFoundEntry } from '../../../../shared/lib/seo-types'

export default defineEventHandler(async (event) => {
  await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const [items, notFound] = await Promise.all([
    db.query.redirects.findMany({
      where: eq(redirects.siteId, siteId),
      orderBy: [desc(redirects.createdAt)],
    }),
    listNotFoundLogs(db, siteId),
  ])
  return {
    redirects: items satisfies AdminRedirect[],
    notFound: notFound satisfies NotFoundEntry[],
  }
})

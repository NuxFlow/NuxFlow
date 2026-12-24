import { defineEventHandler } from 'h3'
import { useDb } from '../../../utils/db'
import { requireSiteId } from '../../../utils/site-context'
import { requireRole, roleAtLeast } from '../../../utils/permissions'
import { listOAuthConnections } from '../../../utils/oauth/tokens'
import type { OAuthConnectionListing } from '../../../../shared/lib/oauth'

// Settings → API keys → Connected apps. Admins see everyone's, anyone else their own.
export default defineEventHandler(async (event): Promise<{ connections: OAuthConnectionListing[] }> => {
  const siteId = requireSiteId(event)
  const { userId, role } = await requireRole(event, 'author')
  return { connections: await listOAuthConnections(useDb(event), siteId, { userId, all: roleAtLeast(role, 'admin') }) }
})

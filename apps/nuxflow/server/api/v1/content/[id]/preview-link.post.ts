import { defineEventHandler, getRequestURL, getRouterParam } from 'h3'
import { requireSiteId } from '../../../../utils/site-context'
import { useDb } from '../../../../utils/db'
import { contentItems } from '@nuxflow/db/schema'
import { assertCanEditContentItem, requireRole } from '../../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../../utils/audit'
import { getContentItemOrThrow } from '../../../../utils/content-queries'
import { scopedById } from '../../../../utils/db-helpers'
import { bufferToHex } from '../../../../utils/buffer'

/** How long a preview link works after the last time someone asked for it. */
const PREVIEW_LINK_HOURS = 48

export default defineEventHandler(async (event) => {
  const { userId, role } = await requireRole(event, 'author')
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const db = useDb(event)

  const item = await getContentItemOrThrow(db, siteId, id, 'Content not found')
  assertCanEditContentItem(role, userId, item)

  // One link per item. While it's still valid it is kept and given another 48 hours, so a
  // link already sent to someone keeps working — every Preview click used to replace it.
  // Publishing, a new password or an access change still clear it (content PATCH).
  const expiresAt = new Date(Date.now() + PREVIEW_LINK_HOURS * 60 * 60 * 1000).toISOString()
  const current = item.previewToken && item.previewTokenExpiresAt && Date.parse(item.previewTokenExpiresAt) > Date.now()
    ? item.previewToken
    : null
  const token = current ?? bufferToHex(crypto.getRandomValues(new Uint8Array(32)))

  const tokenUpdate = db
    .update(contentItems)
    .set({ previewToken: token, previewTokenExpiresAt: expiresAt })
    .where(scopedById(contentItems.id, id, contentItems.siteId, siteId))

  // The link must point at THIS site's domain — the token only resolves against the
  // site it was issued for (see preview/[token].get.ts), and the deployment-wide
  // `siteUrl` is some other site's domain on every secondary site of a multi-site install.
  const baseUrl = getRequestURL(event).origin

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'generate',
    resource: 'preview_link',
    resourceId: id,
  })
  await batchWithAudit(db, [tokenUpdate], auditInsert)

  return { url: `${baseUrl}/api/preview/${token}` }
})

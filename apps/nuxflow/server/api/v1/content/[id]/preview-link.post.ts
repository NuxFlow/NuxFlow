import { defineEventHandler, getRequestURL, getRouterParam } from 'h3'
import { requireSiteId } from '../../../../utils/site-context'
import { useDb } from '../../../../utils/db'
import { contentItems } from '@nuxflow/db/schema'
import { assertCanEditContentItem, requireRole } from '../../../../utils/permissions'
import { buildAuditLogInsert, batchWithAudit } from '../../../../utils/audit'
import { getContentItemOrThrow } from '../../../../utils/content-queries'
import { scopedById } from '../../../../utils/db-helpers'
import { bufferToHex } from '../../../../utils/buffer'

export default defineEventHandler(async (event) => {
  const { userId, role } = await requireRole(event, 'author')
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!

  const db = useDb(event)

  const item = await getContentItemOrThrow(db, siteId, id, 'Content not found')
  assertCanEditContentItem(role, userId, item)

  const token = bufferToHex(crypto.getRandomValues(new Uint8Array(32)))
  const expiresAt = new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString()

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

import type { H3Event } from 'h3'
import { getRequestURL } from 'h3'
import { contentItems } from '@nuxflow/db/schema'
import type { Db } from './db'
import { buildAuditLogInsert, batchWithAudit } from './audit'
import { scopedById } from './db-helpers'
import { bufferToHex } from './buffer'

/** How long a preview link works after the last time someone asked for it. */
const PREVIEW_LINK_HOURS = 48

/**
 * The item's preview link (`/api/preview/<token>`), shared by the editor's Preview button
 * (content/[id]/preview-link.post.ts) and MCP `create_preview_link`. The caller checks the
 * person may edit the item. A live page's link shows its working copy (content-drafts.ts).
 */
export async function issuePreviewLink(
  event: H3Event,
  db: Db,
  siteId: string,
  item: { id: string; previewToken: string | null; previewTokenExpiresAt: string | null },
  userId: string,
): Promise<{ url: string; expiresAt: string }> {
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
    .where(scopedById(contentItems.id, item.id, contentItems.siteId, siteId))

  const auditInsert = buildAuditLogInsert(event, userId, {
    action: 'generate',
    resource: 'preview_link',
    resourceId: item.id,
  })
  await batchWithAudit(db, [tokenUpdate], auditInsert)

  // The link must point at THIS site's domain — the token only resolves against the
  // site it was issued for (see preview/[token].get.ts), and the deployment-wide
  // `siteUrl` is some other site's domain on every secondary site of a multi-site install.
  return { url: `${getRequestURL(event).origin}/api/preview/${token}`, expiresAt }
}

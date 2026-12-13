import { defineEventHandler, getRouterParam, setHeader } from 'h3'
import { useDb } from '../../../../utils/db'
import { requireRole } from '../../../../utils/permissions'
import { getVideoAssetByIdOrThrow } from '../../../../utils/resource-queries'
import { videoAssets } from '@nuxflow/db/schema'
import { scopedById } from '../../../../utils/db-helpers'
import { requireSiteId } from '../../../../utils/site-context'
import { getStreamVideo, streamAccountFor, withAdminPlayback } from '../../../../utils/stream'
import { findMediaUsage } from '../../../../utils/media-usage'
import { parseQuery } from '../../../../utils/validate'
import { z } from 'zod'

// ?usage=1 adds the pages that show this video (asked before deleting it: QA GAP-012).
// Off by default, since the page polls this while a video processes.
const querySchema = z.object({ usage: z.enum(['1']).optional() })

export default defineEventHandler(async (event) => {
  await requireRole(event, 'viewer')
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const { usage: wantUsage } = parseQuery(event, querySchema)
  const db = useDb(event)

  let asset = await getVideoAssetByIdOrThrow(db, siteId, id)
  setHeader(event, 'Cache-Control', 'private, no-store')

  // If the video is still processing/uploading, sync status with Cloudflare Stream
  if (asset.status === 'processing' || asset.status === 'uploading') {
    const account = await streamAccountFor(event, asset.streamAccount)
    if (account) {
      try {
        const res = await getStreamVideo(account, asset.cloudflareStreamId)
        if (res === null) {
          // Video no longer exists on Cloudflare Stream (expired/deleted) — stop polling.
          await db.update(videoAssets)
            .set({ status: 'failed', reservedMinutes: 0 })
            .where(scopedById(videoAssets.id, id, videoAssets.siteId, siteId))
          asset = { ...asset, status: 'failed', reservedMinutes: 0 }
        } else if (res) {
          const cfState = res.status?.state
          const duration = res.duration && res.duration > 0 ? Math.round(res.duration) : null
          const thumbnailUrl = res.thumbnail || null
          let newStatus: 'ready' | 'processing' | 'failed' | 'uploading' = asset.status

          if (cfState === 'ready') {
            newStatus = 'ready'
          } else if (cfState === 'error') {
            newStatus = 'failed'
          }

          // If metadata has changed, write back to DB
          if (newStatus !== asset.status || duration !== asset.duration || (thumbnailUrl && !asset.thumbnailUrl)) {
            const update = {
              status: newStatus,
              duration: duration ?? asset.duration,
              thumbnailUrl: asset.thumbnailUrl ?? thumbnailUrl,
              ...(newStatus === 'ready' || newStatus === 'failed' ? { reservedMinutes: 0 } : {}),
            }
            await db.update(videoAssets)
              .set(update)
              .where(scopedById(videoAssets.id, id, videoAssets.siteId, siteId))
            asset = { ...asset, ...update }
          }
        }
      } catch (err) {
        console.error('Error syncing stream details:', err)
      }
    }
  }

  const result = await withAdminPlayback(event, siteId, asset)
  if (!wantUsage) return result
  // Every embed form (Stream URL, iframe, Canvas/TipTap video) carries the Stream uid.
  const usage = await findMediaUsage(db, siteId, { url: '', storageKey: asset.cloudflareStreamId })
  return { ...result, usage }
})

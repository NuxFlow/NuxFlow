import { defineEventHandler } from 'h3'
import { useDb } from '../../../../utils/db'
import { requireRole, roleAtLeast } from '../../../../utils/permissions'
import { videoAssets } from '@nuxflow/db/schema'
import { created, forbidden, notFound } from '../../../../utils/response'
import { parseBody } from '../../../../utils/validate'
import { z } from 'zod'
import { requireSiteId } from '../../../../utils/site-context'
import { and, eq } from 'drizzle-orm'
import { getStreamVideo, STREAM_ID_RE, streamAccountFor, streamNotConfigured, type StreamVideoDetails } from '../../../../utils/stream'

const bodySchema = z.object({
  // Cloudflare Stream video UIDs are 32 hex characters; anything else is never a real
  // upload, and the value is interpolated into a Cloudflare API URL below.
  uid: z.string().regex(STREAM_ID_RE, 'Invalid video UID').transform(v => v.toLowerCase()),
  title: z.string().trim().max(500).optional(),
  // Sent by the browser; the row already has the size token.post.ts was given.
  size: z.number().int().nonnegative().optional(),
})

export default defineEventHandler(async (event) => {
  const { userId, role } = await requireRole(event, 'author')
  const siteId = requireSiteId(event)
  const { uid, title } = await parseBody(event, bodySchema)

  // The browser calls this once its upload has finished. token.post.ts wrote the row when
  // the upload started: bring it up to date with Stream (still processing, or ready). The
  // uid is client-supplied, so no row for this site means this site never started it.
  const db = useDb(event)
  const existing = await db.query.videoAssets.findFirst({
    where: and(eq(videoAssets.siteId, siteId), eq(videoAssets.cloudflareStreamId, uid)),
  })
  if (!existing) notFound('This site has no upload with that UID.')
  if (!roleAtLeast(role, 'editor') && existing.uploadedBy !== userId) {
    forbidden('Only an editor can update someone else\'s video')
  }
  const account = await streamAccountFor(event, existing.streamAccount)
  if (!account) streamNotConfigured()
  const details = await getStreamVideo(account, uid)
  const status = details ? statusOf(details) : 'failed'
  const update = {
    status,
    duration: details?.duration && details.duration > 0 ? Math.round(details.duration) : existing.duration,
    thumbnailUrl: details?.thumbnail || existing.thumbnailUrl,
    ...(status === 'ready' || status === 'failed' ? { reservedMinutes: 0 } : {}),
    ...(title && { title }),
  }
  await db.update(videoAssets).set(update).where(and(eq(videoAssets.id, existing.id), eq(videoAssets.siteId, siteId)))
  return created(event, { id: existing.id, title: update.title ?? existing.title, cloudflareStreamId: uid, status })
})

function statusOf(details: StreamVideoDetails): 'processing' | 'ready' | 'failed' {
  const state = details.status?.state
  return state === 'ready' ? 'ready' : state === 'error' ? 'failed' : 'processing'
}

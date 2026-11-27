import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { generateText } from 'ai'
import { requireRole } from '../../../utils/permissions'
import { requireAiSdkModel, loadImageBytesForAi, isSystemicAiError, findAllowanceError, aiErrorMessage, VISION_IMAGE_TYPES } from '../../../utils/ai-sdk'
import { allowanceForbidden } from '../../../utils/ai-allowance'
import { rateLimit } from '../../../utils/rate-limit'
import { useDb } from '../../../utils/db'
import { writeAuditLog } from '../../../utils/audit'
import { aiAuditDetails, auditAction } from '../../../utils/ai-provenance'
import { media } from '@nuxflow/db/schema'
import { and, asc, eq, inArray, isNull, notInArray, or } from 'drizzle-orm'
import { requireSiteId } from '../../../utils/site-context'
import type { BulkAltTextResult } from '../../../../shared/lib/media-types'

// The person asked for alt text on the images that had none (Media → Write missing alt
// text); each description stays editable in the library afterwards.
const BULK_ALT_TEXT_ASSIST = { kind: 'alt-text', instruction: 'Write missing alt text', summary: 'AI-written image descriptions' }

const bodySchema = z.object({
  // Specific images to (re)generate alt text for; omitted = images that have none yet.
  mediaIds: z.array(z.string()).max(200).optional(),
  // Images that already failed earlier in this run — skipped so a persistently failing
  // image can't be picked again on every batch and stall the run.
  skipIds: z.array(z.string()).max(1000).optional(),
})

const SYSTEM = `You are an accessibility expert. Write concise, descriptive alt text for an image. Return ONLY the alt text string, no quotes, no explanation.`

// Images handled per request. The work runs inline while the admin page waits — not in
// waitUntil(), whose 30-second budget after the response a batch of vision calls can't
// fit (https://developers.cloudflare.com/workers/runtime-apis/context/) and which used to
// get silently cancelled part-way. The media page calls this in a loop while `hasMore`, showing progress as it goes.
const BATCH_SIZE = 5

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  // One batch per call, looped by the client: generous enough for a large library, still a
  // ceiling on how fast a runaway loop can spend AI credit.
  await rateLimit(event, { limit: 30, windowMs: 60_000, keyPrefix: 'ai-bulk-alt-text' })

  const model = await requireAiSdkModel(event, 'vision', { userId })

  const { mediaIds, skipIds } = await parseBody(event, bodySchema)
  const siteId = requireSiteId(event)
  const db = useDb(event)

  const where = and(
    eq(media.siteId, siteId),
    // Only formats the vision models can read — an SVG used to "fail" on every run.
    inArray(media.mimeType, [...VISION_IMAGE_TYPES]),
    mediaIds?.length ? inArray(media.id, mediaIds) : or(isNull(media.altText), eq(media.altText, '')),
    skipIds?.length ? notInArray(media.id, skipIds) : undefined,
  )

  const candidates = await db.query.media.findMany({
    where,
    columns: { id: true, originalName: true, mimeType: true, url: true },
    limit: mediaIds?.length ? mediaIds.length : BATCH_SIZE + 1,
    // A stable order (oldest first — ids are ULIDs), so the page's repeated calls walk the
    // library predictably rather than in whatever order SQLite happens to return.
    orderBy: [asc(media.id)],
  })
  // Chosen images are described in the order they were picked: with no ORDER BY the rows
  // came back in an unspecified order, so a key error could stop the run before images
  // listed earlier were reached.
  if (mediaIds?.length) {
    const position = new Map(mediaIds.map((id, i) => [id, i]))
    candidates.sort((a, b) => position.get(a.id)! - position.get(b.id)!)
  }
  const batch = candidates.slice(0, BATCH_SIZE)

  const updated: Array<{ id: string; altText: string }> = []
  const failed: string[] = []
  let stopError: unknown

  for (const file of batch) {
    try {
      // The model needs the actual image — see alt-text.post.ts.
      const { data, mediaType } = await loadImageBytesForAi(event, file.url, file.mimeType)
      const { text } = await generateText({
        model,
        system: SYSTEM,
        messages: [{
          role: 'user',
          content: [
            { type: 'text', text: `Generate alt text for this image (filename: "${file.originalName}").` },
            { type: 'image', image: data, mediaType },
          ],
        }],
        maxOutputTokens: 100,
      })
      const altText = text.trim()
      await db.update(media).set({ altText }).where(and(eq(media.id, file.id), eq(media.siteId, siteId)))
      updated.push({ id: file.id, altText })
    }
    catch (err) {
      // Logged so a systemic problem (bad key, provider outage) is diagnosable rather than
      // showing up only as a failure count in the admin UI.
      console.error(`[bulk-alt-text] Failed to generate alt text for media ${file.id} ("${file.originalName}")`, err)
      failed.push(file.id)
      // A bad key, a used-up AI allowance or a rate limit fails every image the same way —
      // stop here with the real reason rather than letting the page loop through the whole
      // library marking each one "failed". Images already done in this batch are saved.
      if (isSystemicAiError(err)) {
        stopError = err
        break
      }
    }
  }

  if (batch.length) {
    // One audit row per batch rather than per image.
    await writeAuditLog(event, userId, {
      action: auditAction('update', BULK_ALT_TEXT_ASSIST),
      resource: 'media',
      resourceId: 'bulk-alt-text',
      after: { siteId, processed: updated.length, skipped: failed.length, total: batch.length, ...aiAuditDetails(BULK_ALT_TEXT_ASSIST) },
    })
  }

  if (stopError) {
    const allowance = findAllowanceError(stopError)
    if (allowance) allowanceForbidden(allowance)
    throw httpError({ status: 502, message: aiErrorMessage(stopError) })
  }

  // For an explicit id list the caller sends the rest next time; otherwise the extra row
  // fetched above (BATCH_SIZE + 1) says whether more untagged images are waiting.
  const hasMore = candidates.length > batch.length

  return {
    processed: updated.length,
    skipped: failed.length,
    updated,
    failed,
    hasMore,
  } satisfies BulkAltTextResult
})

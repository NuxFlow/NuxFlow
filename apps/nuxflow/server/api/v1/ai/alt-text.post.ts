import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { generateText } from 'ai'
import { requireRole } from '../../../utils/permissions'
import { requireAiSdkModel, callAiOrThrow, loadImageBytesForAi, isVisionImageType, VISION_IMAGE_TYPE_MESSAGE } from '../../../utils/ai-sdk'
import { rateLimit } from '../../../utils/rate-limit'
import { useDb } from '../../../utils/db'
import { getMediaByIdOrThrow } from '../../../utils/resource-queries'
import { requireSiteId } from '../../../utils/site-context'

const bodySchema = z.object({ mediaId: z.string() })

const SYSTEM = `You are an accessibility expert. Write concise, descriptive alt text for an image. Return ONLY the alt text string, no quotes, no explanation.`

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'author')
  // One vision call per request, which costs provider tokens — same limit as the other
  // single-call AI routes (grammar.post.ts, generate-content.post.ts).
  await rateLimit(event, { limit: 15, windowMs: 60_000, keyPrefix: 'ai-alt-text' })
  const model = await requireAiSdkModel(event, 'vision', { userId })

  const { mediaId } = await parseBody(event, bodySchema)
  const siteId = requireSiteId(event)
  const db = useDb(event)

  const file = await getMediaByIdOrThrow(db, siteId, mediaId, 'Media not found', { originalName: true, url: true, mimeType: true })
  if (!isVisionImageType(file.mimeType)) validationError(VISION_IMAGE_TYPE_MESSAGE)

  // The model needs to actually see the image — a prompt built only from the filename
  // (e.g. "IMG_2384.jpg") gives it nothing to describe and produces plausible-sounding but
  // fabricated alt text, which is worse for accessibility than no alt text at all.
  const { data, mediaType } = await callAiOrThrow(() => loadImageBytesForAi(event, file.url, file.mimeType))

  const { text } = await callAiOrThrow(() =>
    generateText({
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
    }),
  )
  return { altText: text.trim() }
})

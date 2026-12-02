import { defineEventHandler, getRouterParam, setHeader } from 'h3'
import { createWorkersAI } from 'workers-ai-provider'
import { generateSpeech } from 'ai'
import { useDb } from '../../../utils/db'
import { getCfBindings, getWorkersAiBinding, waitUntil } from '../../../utils/cf-env'
import { sha256Hex } from '../../../utils/buffer'
import { callAiOrThrow } from '../../../utils/ai-sdk'
import { assertAiAllowance, recordAiCall, speechCredits } from '../../../utils/ai-allowance'
import { checkPlanLimit } from '../../../utils/hosting-plans'
import { extractPlainText } from '../../../utils/tiptap-text'
import { rateLimit } from '../../../utils/rate-limit'
import { contentItems, sites, siteSettings } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { requireSiteId } from '../../../utils/site-context'

// Deepgram Aura-2 (like every TTS model) has a real per-request input-length ceiling — this
// also just keeps a single "Listen" click to a reasonable, fast-to-generate chunk rather
// than a full 5,000-word essay. Long-form articles get their first ~2 minutes of audio; a
// "continue reading" chunked-playback UI is a real follow-up, not implemented here.
const MAX_TEXT_LENGTH = 3000

/**
 * "Listen to this article" — generates spoken audio for a published page's body text via
 * Workers AI's text-to-speech model, on demand (not pre-generated/cached — a real follow-up
 * once usage patterns justify the extra complexity of a cache layer + invalidation-on-edit).
 * A separate top-level route rather than nested under public/pages/[slug]/ deliberately —
 * mixing a flat `pages/[slug].get.ts` with a `pages/[slug]/` folder is the exact pattern
 * CLAUDE.md documents as confusing Nitro's typed-route matching (see its "$fetch" /
 * "Historical typecheck bug" notes) — avoided entirely by using a distinct path segment.
 */
export default defineEventHandler(async (event) => {
  await rateLimit(event, { limit: 10, windowMs: 60_000, keyPrefix: 'listen' })

  const ai = getWorkersAiBinding(event)
  if (!ai) throw httpError({ status: 503, message: 'Text-to-speech requires the Workers AI binding.' })

  const siteId = requireSiteId(event)
  const slug = getRouterParam(event, 'slug')!

  const db = useDb(event)
  const listenSetting = await db.query.siteSettings.findFirst({
    where: and(eq(siteSettings.siteId, siteId), eq(siteSettings.key, 'frontend.show_listen')),
    columns: { value: true },
  })
  if (listenSetting && (listenSetting.value === false || listenSetting.value === 'false')) {
    throw forbidden('Listening is disabled on this site.')
  }

  const item = await db.query.contentItems.findFirst({
    where: and(
      eq(contentItems.siteId, siteId),
      eq(contentItems.slug, slug),
      eq(contentItems.status, 'published'),
      eq(contentItems.visibility, 'public'),
    ),
    columns: { id: true, content: true, locale: true },
  })
  if (!item) throw notFound('Content not found')

  // The only voice here is English; a French page read by it is gibberish, and still costs
  // credits. ContentPage hides the button on other languages.
  const locale = item.locale || (await db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { locale: true } }))?.locale || 'en'
  if (!/^en(?:-|$)/i.test(locale)) throw validationError('Listening is only available for English pages.')

  // Canvas pages are a block layout, not prose — there's no single "article text" to read.
  const isCanvas = (item.content as { type?: string } | null)?.type === 'canvas'
  if (isCanvas) throw validationError('This page has no readable article text.')

  const text = extractPlainText(item.content).slice(0, MAX_TEXT_LENGTH)
  if (!text) throw validationError('This page has no readable article text.')

  const { r2 } = getCfBindings(event)
  const textHash = (await sha256Hex(text)).slice(0, 24)
  const cacheKey = `_private/${siteId}/tts/${item.id}/${textHash}.mp3`
  if (r2) {
    try {
      const cached = await r2.get(cacheKey)
      if (cached) {
        setHeader(event, 'Content-Type', 'audio/mpeg')
        setHeader(event, 'Cache-Control', 'public, max-age=86400')
        return new Uint8Array(await cached.arrayBuffer())
      }
    } catch {
      // Cache read failure falls through to speech synthesis.
    }
  }

  const workersai = createWorkersAI({ binding: ai })
  // Workers AI, so platform-paid; charged by length (speech has no tokens). Visitors set
  // it off, so it uses the visitor AI allowance, never the team's.
  const credits = speechCredits(text.length)
  await assertAiAllowance(event, credits, 'visitor')
  const { audio } = await callAiOrThrow(() => generateSpeech({
    model: workersai.speech('@cf/deepgram/aura-2-en'),
    text,
    voice: 'asteria',
  }))
  recordAiCall(event, 'platform', credits, 'visitor')

  if (r2) {
    const room = await checkPlanLimit(db, siteId, 'storage', audio.uint8Array.byteLength)
    if (room.allowed) {
      waitUntil(
        event,
        r2.put(cacheKey, audio.uint8Array, { httpMetadata: { contentType: 'audio/mpeg' } }).catch(() => {}),
      )
    }
  }

  setHeader(event, 'Content-Type', 'audio/mpeg')
  setHeader(event, 'Cache-Control', 'private, max-age=3600')
  return audio.uint8Array
})

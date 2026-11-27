import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { generateObject } from 'ai'
import { contentItems } from '@nuxflow/db/schema'
import { and, desc, eq, inArray } from 'drizzle-orm'
import { requireRole } from '../../../utils/permissions'
import { requireAiSdkModel, callAiOrThrow, aiErrorMessage } from '../../../utils/ai-sdk'
import { rateLimit } from '../../../utils/rate-limit'
import { useDb } from '../../../utils/db'
import { getContentItemOrThrow } from '../../../utils/content-queries'
import { contentToMarkdown } from '../../../utils/markdown'
import { clampToWords } from '../../../utils/seo'
import { requireSiteId } from '../../../utils/site-context'
import { getSiteInfo } from '../../../utils/site-info'

const bodySchema = z.object({
  title: z.string().max(300).default(''),
  body: z.string().max(8000).optional(),
  // Generate from a saved content item's actual body (server-side, so Canvas pages work
  // too — the editor only has rendered HTML for prose pages).
  contentId: z.string().max(64).optional(),
  // Generate the site-wide homepage title/description from the site's own content.
  scope: z.enum(['page', 'site']).default('page'),
  // Bulk: suggestions for several saved items at once (SEO -> Audit -> Suggest fixes with
  // AI). Nothing is saved here: the person reviews each one and the page PATCHes the
  // ones they tick, recorded as AI-assisted.
  contentIds: z.array(z.string().max(64)).min(1).max(5).optional(),
}).refine(b => b.title || b.contentId || b.contentIds || b.scope === 'site', { message: 'title, contentId, contentIds or scope "site" is required' })

// Deliberately no .max() here: generateObject enforces the schema at the provider-call
// level, so a model returning 62 characters used to fail the whole call with a 502. The
// limits are asked for in the prompt and enforced by clampToWords() (utils/seo.ts) instead.
const seoSchema = z.object({
  title: z.string().describe('SEO title, at most 60 characters'),
  description: z.string().describe('Meta description, at most 155 characters'),
})

const SYSTEM = `You are an SEO and GEO (generative engine optimization) expert. Write an SEO title (at most 60 characters) and meta description (at most 155 characters) that accurately summarize the given content, lead with its main topic, and read naturally — no clickbait, no keyword stuffing, no quotation marks around the output. Write in the same language as the content.`

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'author')
  // Single generateObject call, same order of magnitude as grammar.post.ts/
  // generate-content.post.ts (both 15/min).
  await rateLimit(event, { limit: 15, windowMs: 60_000, keyPrefix: 'ai-seo' })
  const model = await requireAiSdkModel(event, 'fast', { userId })

  const input = await parseBody(event, bodySchema)
  const db = useDb(event)
  const siteId = requireSiteId(event)

  if (input.contentIds) {
    const items = await db.query.contentItems.findMany({
      where: and(eq(contentItems.siteId, siteId), inArray(contentItems.id, [...new Set(input.contentIds)])),
      columns: { id: true, title: true, content: true, excerpt: true, seoTitle: true, seoDescription: true, version: true },
    })
    // One call per item, a few at a time: a single combined prompt mixed pages up.
    const suggestions = await Promise.all(items.map(async (item) => {
      const base = { id: item.id, title: item.title, version: item.version, current: { seoTitle: item.seoTitle ?? '', seoDescription: item.seoDescription ?? '' } }
      try {
        const body = [item.excerpt, contentToMarkdown(item.content)].filter(Boolean).join('\n\n')
        return { ...base, ...(await suggest(item.title, body)), error: null }
      }
      catch (e) {
        return { ...base, seoTitle: '', seoDescription: '', error: aiErrorMessage(e) }
      }
    }))
    return { suggestions }
  }

  let title = input.title
  let content = input.body ?? ''

  if (input.scope === 'site') {
    const [site, recent] = await Promise.all([
      getSiteInfo(event, siteId),
      db.query.contentItems.findMany({
        where: and(eq(contentItems.siteId, siteId), eq(contentItems.status, 'published'), eq(contentItems.visibility, 'public')),
        orderBy: [desc(contentItems.publishedAt)],
        limit: 20,
        columns: { title: true, excerpt: true, seoDescription: true },
      }),
    ])
    title = title || site?.name || ''
    content = [
      `This is the homepage of the website "${site?.name ?? title}".`,
      content && `Current description: ${content}`,
      recent.length ? `Its recent pages and posts:\n${recent.map(r => `- ${r.title}${r.seoDescription || r.excerpt ? `: ${r.seoDescription || r.excerpt}` : ''}`).join('\n')}` : '',
    ].filter(Boolean).join('\n\n')
  } else if (input.contentId) {
    const item = await getContentItemOrThrow(db, siteId, input.contentId, 'Content not found', { title: true, content: true, excerpt: true })
    title = title || item.title
    content = content || [item.excerpt, contentToMarkdown(item.content)].filter(Boolean).join('\n\n')
  }

  return suggest(title, content)

  async function suggest(pageTitle: string, body: string) {
    const prompt = `Generate an SEO title and meta description.\nTitle: ${pageTitle}\n${body ? `Content:\n${body.slice(0, 4000)}` : ''}`
    const { object } = await callAiOrThrow(() =>
      generateObject({ model, schema: seoSchema, system: SYSTEM, prompt, maxOutputTokens: 300 }),
    )
    return { seoTitle: clampToWords(object.title, 60), seoDescription: clampToWords(object.description, 160) }
  }
})

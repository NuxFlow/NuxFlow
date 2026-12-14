import { defineEventHandler, setHeader } from 'h3'
import { z } from 'zod'
import { useDb } from '../../utils/db'
import { requireRole } from '../../utils/permissions'
import { requireSiteId } from '../../utils/site-context'
import { getAiSdkModel } from '../../utils/ai-sdk'
import { resolveStringSetting } from '../../utils/settings'
import { getTurnstileSecret } from '../../utils/turnstile'
import { chatbotIncluded, getChatbotSettings } from '../../utils/chatbot'
import { chatIndexStatus } from '../../utils/chatbot-index'
import { chatInsights, exportConversationsCsv, getTranscript, listConversations, listKnowledge } from '../../utils/chatbot-admin'
import type { ChatbotStatusResponse } from '../../../shared/lib/chatbot'

// Admin → Chatbot. Not under /api: one more typed API address trips TS2589.
//   ?view=status                      → settings, plan, AI and index state
//   ?view=knowledge                   → FAQ and free-text entries
//   ?view=conversations[&leads=1]     → recent transcripts
//   ?view=conversation&id=            → one transcript
//   ?view=insights                    → last 30 days' totals, and answers that need a look
const querySchema = z.object({
  view: z.enum(['status', 'knowledge', 'conversations', 'conversation', 'insights']).default('status'),
  id: z.string().max(40).optional(),
  leads: z.enum(['0', '1']).optional(),
  q: z.string().trim().max(200).optional(),
  format: z.enum(['json', 'csv']).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
})

const PAGE_SIZE = 30

export default defineEventHandler(async (event) => {
  await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const db = useDb(event)
  const q = parseQuery(event, querySchema)
  setHeader(event, 'Cache-Control', 'private, no-store')

  switch (q.view) {
    case 'knowledge':
      return { entries: await listKnowledge(db, siteId) }
    case 'conversations':
      if (q.format === 'csv') {
        setHeader(event, 'Content-Type', 'text/csv; charset=utf-8')
        setHeader(event, 'Content-Disposition', 'attachment; filename="chatbot-conversations.csv"')
        return exportConversationsCsv(db, siteId, { leadsOnly: q.leads === '1', q: q.q || undefined })
      }
      return { ...await listConversations(db, siteId, { leadsOnly: q.leads === '1', q: q.q || undefined, limit: PAGE_SIZE, offset: (q.page - 1) * PAGE_SIZE }), page: q.page, pageSize: PAGE_SIZE }
    case 'conversation':
      return getTranscript(db, siteId, q.id ?? '')
    case 'insights':
      return chatInsights(db, siteId)
    default: {
      const settings = await getChatbotSettings(event)
      const [planIncluded, model, index, siteKey, turnstileSecret] = await Promise.all([
        chatbotIncluded(db, siteId),
        getAiSdkModel(event, 'fast', { trigger: 'chat' }),
        chatIndexStatus(event, db, siteId, settings),
        resolveStringSetting(event, 'integrations.turnstile_site_key'),
        getTurnstileSecret(event),
      ])
      return { settings, planIncluded, aiAvailable: !!model, index, turnstile: !!siteKey && !!turnstileSecret } satisfies ChatbotStatusResponse
    }
  }
})

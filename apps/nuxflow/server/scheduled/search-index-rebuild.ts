import { getFallbackEnv } from '../utils/cf-env'
import { useDb } from '../utils/db'
import { createSystemEvent } from '../utils/system-event'
import { runSearchIndexRebuild } from '../utils/search-index-rebuild'
import { runKeywordIndexBackfill } from '../utils/keyword-index-backfill'
import type { ScheduledCloudflareContext } from './publish-scheduled'

/**
 * Every run: a few batches of the smart-search rebuild when the Vectorize index's model
 * has changed, otherwise one KV read (see server/utils/search-index-rebuild.ts); and, until
 * it has finished once, a batch of the keyword-index body backfill (keyword-index-backfill.ts).
 */
export const rebuildSearchIndex = async (cloudflare?: ScheduledCloudflareContext) => {
  const env = cloudflare?.env ?? getFallbackEnv()
  if (!env) return 'no bindings'
  const event = createSystemEvent({ env, ctx: cloudflare?.context })
  const db = useDb()
  const backfill = await runKeywordIndexBackfill(event, db)
    .catch((err) => {
      console.error('[search-index-rebuild] Keyword index backfill failed:', err)
      return null
    })
  const state = await runSearchIndexRebuild(event, db)
  const parts = [
    state ? `${state.status}: ${state.processed} pages` : 'nothing to do',
    backfill && !backfill.done ? `keyword backfill: ${backfill.processed} pages` : null,
  ]
  return parts.filter(Boolean).join('; ')
}

import type { H3Event } from 'h3'
import { and, asc, eq, gt, isNull, notInArray, or } from 'drizzle-orm'
import { contentItems, sites } from '@nuxflow/db/schema'
import type { Db } from './db'
import { getCfBindings } from './cf-env'
import { IN_LIST_CHUNK } from './db-helpers'
import { SEARCH_ROW_COLUMNS, writeSearchRows } from './search'

/**
 * One pass over every published, public page writing its full body into the keyword search
 * index (`search_index`). Before reindexContentItems() existed, pages published by the
 * scheduler, imported, or seeded were indexed by the SQLite trigger alone — excerpt only —
 * so their text wasn't searchable. Runs from the `search-index-rebuild` task, a batch per
 * run, resumable (cursor in this Worker's PLUGIN_KV, so each pool does its own sites), and
 * is a single cached KV read once finished. Bump BACKFILL_VERSION to run it again.
 */

// v2: re-indexes Canvas JSON-encoded props cleanly after collectCanvasValue() fix.
const BACKFILL_VERSION = 2
const STATE_KEY = `search-index:keyword-body:v${BACKFILL_VERSION}`
/** Items per run (one SELECT, one DELETE, a few INSERTs). */
const BATCH_SIZE = IN_LIST_CHUNK

interface BackfillState {
  cursor: string | null
  processed: number
  done: boolean
}

let _done = false

export async function runKeywordIndexBackfill(event: H3Event, db: Db): Promise<BackfillState | null> {
  if (_done) return null
  const { kv } = getCfBindings(event)
  if (!kv) return null
  const state = await kv.get<BackfillState>(STATE_KEY, { type: 'json' }) ?? { cursor: null, processed: 0, done: false }
  if (state.done) {
    _done = true
    return state
  }

  const rows = await db.select(SEARCH_ROW_COLUMNS)
    .from(contentItems)
    .innerJoin(sites, eq(sites.id, contentItems.siteId))
    .where(and(
      eq(contentItems.status, 'published'),
      eq(contentItems.visibility, 'public'),
      // Not a copy mid-move (move-state.ts): its rows are being written or purged.
      or(isNull(sites.moveState), notInArray(sites.moveState, ['incoming', 'moved'])),
      state.cursor ? gt(contentItems.id, state.cursor) : undefined,
    ))
    .orderBy(asc(contentItems.id))
    .limit(BATCH_SIZE)

  await writeSearchRows(db, rows.map(r => r.id), rows)
  const next: BackfillState = {
    cursor: rows.at(-1)?.id ?? state.cursor,
    processed: state.processed + rows.length,
    done: rows.length < BATCH_SIZE,
  }
  await kv.put(STATE_KEY, JSON.stringify(next))
  if (next.done) _done = true
  return next
}

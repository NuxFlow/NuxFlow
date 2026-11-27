import { defineEventHandler, setHeader } from 'h3'
import { useReplicaDb } from '../../utils/db'
import { dynamicPlugins } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { withEdgeCache } from '../../utils/edge-cache'

const CACHE_MAX_AGE = 60

// Public, unauthenticated plugin listing for the client-side block registry
// (dynamic-plugins.client.ts) — every visitor needs this, not just admins, since
// Canvas pages with dynamic-plugin blocks render for anyone. Deliberately narrow:
// never returns checksums, signature, or publisherPublicKey — those stay behind
// the admin-only GET /api/v1/dynamic-plugins used by the plugin management page.
export default defineEventHandler(async (event) => {
  const siteId = event.context.siteId
  if (!siteId) return { plugins: [] }

  setHeader(event, 'Cache-Control', `public, max-age=${CACHE_MAX_AGE}, stale-while-revalidate=300`)

  return withEdgeCache(event, CACHE_MAX_AGE, async () => {
    const db = useReplicaDb(event)
    // Switched-off plugins (and ones with no block code) aren't anyone's business: their
    // block definitions stay private until an admin turns them on.
    const rows = await db.query.dynamicPlugins.findMany({
      where: and(eq(dynamicPlugins.siteId, siteId), eq(dynamicPlugins.isActive, true), eq(dynamicPlugins.hasClient, true)),
      columns: { id: true, isActive: true, hasClient: true, blockDefinitions: true },
    })

    return {
      plugins: rows.map(r => ({
        id: r.id,
        isActive: r.isActive,
        hasClient: r.hasClient,
        blockDefinitions: r.blockDefinitions ?? [],
      })),
    }
  })
})

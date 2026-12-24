import { getRequestURL } from 'h3'
import { and, eq } from 'drizzle-orm'
import { contentItems } from '@nuxflow/db/schema'
import { getSiteInfo } from './site-info'
import { publicPathForItem } from '../../shared/lib/seo-utils'
import type { McpToolContext } from './mcp-common'

/**
 * Where a person checks an item an assistant has written: its page in the admin, and its
 * public address while it's live (null otherwise). Built on the address the MCP request
 * came to, which is this site's own domain.
 */
export async function mcpItemLinks(
  ctx: McpToolContext,
  item: { id: string; slug: string; locale: string | null; sourceItemId: string | null; status: string },
): Promise<{ adminUrl: string; liveUrl: string | null }> {
  const origin = getRequestURL(ctx.event).origin
  const adminUrl = `${origin}/admin/content/${item.id}`
  if (item.status !== 'published') return { adminUrl, liveUrl: null }

  const source = item.sourceItemId
    ? await ctx.db.query.contentItems.findFirst({
        where: and(eq(contentItems.id, item.sourceItemId), eq(contentItems.siteId, ctx.siteId)),
        columns: { slug: true },
      })
    : null
  const site = await getSiteInfo(ctx.event, ctx.siteId)
  const path = publicPathForItem({ slug: item.slug, locale: item.locale, sourceSlug: source?.slug ?? null }, site?.locale || 'en')
  return { adminUrl, liveUrl: `${origin}${path}` }
}

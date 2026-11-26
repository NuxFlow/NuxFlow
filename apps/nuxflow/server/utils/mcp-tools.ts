import { notifyReviewChange } from './review-notify'
import { z } from 'zod'
import { and, asc, eq, desc, inArray, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { checkPlanLimit, planLimitMessage } from './hosting-plans'
import { contentItems, taxonomies, taxonomyTerms } from '@nuxflow/db/schema'
import { ASSISTANT_SETTINGS, type AssistantSettingDef } from '../../shared/lib/assistant'
import { checkAssistantSettings, readAssistantSettings, saveAssistantSettings } from './assistant-settings'
import { hasApiKeyScope, canEditContentItem, AUTHOR_SETTABLE_STATUSES, type Role } from './permissions'
import { archiveReplacedTranslations, getContentItem, getContentTypeBySlug } from './content-queries'
import { hasPaidUpcomingBookings, reconcileBookings } from './event-rsvp'
import { scopedById } from './db-helpers'
import { writeAuditLog } from './audit'
import { semanticSearch, upsertContentEmbedding, deleteContentEmbedding } from './embeddings'
import { searchIndex } from './search'
import { purgeContentCache } from './edge-cache'
import { waitUntil } from './cf-env'
import { itemPublicPath } from './public-page'
import { contentUrlMoves, notifyIndexNow, redirectContentMoves } from './content-url-moves'
import { queueContentHook } from './plugin-hooks'
import { queueContentPublishedPush } from './push-content'
import { checkContentDates, contentDateFields } from './content-dates'
import { inlineImageProblem } from './inline-images'
import { getSiteInfo } from './site-info'
import { settingsForEditor } from './page-password'
import { errorMessage, httpErrorStatus } from './errors'
import { MCP_SITE_TOOLS, callSiteTool } from './mcp-site-tools'
import { MCP_BUSINESS_TOOLS, callBusinessTool } from './mcp-business-tools'
import { apiKeyRoleAtLeast, textResult, type McpToolContext, type McpToolDefinition, type McpToolResult } from './mcp-common'
import { contentSlugProblem, getContentTermIds, getPublicItemTerms, getTaxonomyContentTypeSlugs, getTermRefsWithAncestors, replaceContentTermsStatements } from './taxonomy'
import { slugify } from '../../shared/lib/slug'

// Tool implementations for the MCP server (server/api/v1/mcp.ts), which stays protocol
// plumbing (JSON-RPC dispatch). Content, taxonomy and settings tools live here; media,
// menus, redirects and form submissions in mcp-site-tools.ts; bookings, orders, stock,
// inbox, comments and analytics in mcp-business-tools.ts.

const CONTENT_STATUS = z.enum(['draft', 'review', 'published', 'scheduled', 'archived'])

// Each tool's Zod schema (runtime validation, via safeParse below) is co-located with its
// hand-written JSON-Schema `inputSchema` (advertised to MCP clients via tools/list) in the
// same TOOLS entry specifically so the two can't silently drift apart the way they could
// when they lived in two unrelated places in mcp.ts. There's no zod-to-json-schema (or
// equivalent) dependency in this project to derive one from the other automatically — if
// one is ever added, this is the place to generate `inputSchema` from `argsSchema` instead
// of maintaining both by hand. Until then: **when you change an argsSchema below, update
// its sibling inputSchema in the same edit.**

const listContentArgsSchema = z.object({
  type: z.string().min(1).optional(),
  status: CONTENT_STATUS.optional(),
  limit: z.coerce.number().int().positive().optional(),
})

const getContentArgsSchema = z.object({
  id: z.string().min(1).optional(),
  slug: z.string().min(1).optional(),
})

const createContentArgsSchema = z.object({
  title: z.string().min(1).max(500),
  slug: z.string().min(1).max(500),
  content: z.unknown().optional(),
  type: z.string().optional(),
  status: CONTENT_STATUS.optional(),
  ...contentDateFields,
})

const updateContentArgsSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1).max(500).optional(),
  slug: z.string().min(1).max(500).optional(),
  content: z.unknown().optional(),
  status: CONTENT_STATUS.optional(),
  ...contentDateFields,
})

const deleteContentArgsSchema = z.object({
  id: z.string().min(1),
})

const searchContentArgsSchema = z.object({
  query: z.string().min(1).max(500),
  limit: z.coerce.number().int().positive().optional(),
})

const listTaxonomiesArgsSchema = z.object({})

const getSiteSettingsArgsSchema = z.object({})
const updateSiteSettingsArgsSchema = z.object({
  settings: z.record(z.string(), z.union([z.string(), z.boolean(), z.number()])),
  request: z.string().trim().max(2000).default(''),
})

// Terms are addressed as "{taxonomySlug}/{termSlug}" (e.g. "category/news") rather than
// by ULID — the same reason ai/suggest-terms.post.ts avoids ids: a model reproduces a
// short readable slug path far more reliably than an opaque 26-character id.
const createTermArgsSchema = z.object({
  taxonomy: z.string().min(1).max(100),
  name: z.string().trim().min(1).max(100),
  slug: z.string().trim().max(100).optional(),
  description: z.string().max(1000).optional(),
  parent: z.string().trim().max(100).optional(),
})

const setContentTermsArgsSchema = z.object({
  id: z.string().min(1),
  terms: z.array(z.string().regex(/^[^/]+\/[^/]+$/, 'Each term must be "taxonomySlug/termSlug"')).max(200),
})

// Advertised on create_content and update_content, alongside contentDateFields above.
const DATE_INPUT_PROPERTIES = {
  scheduledAt: { type: 'string', description: 'When to publish, as ISO 8601 with a time zone (e.g. "2027-07-15T17:00:00Z"). Required when status is "scheduled".' },
  eventStartAt: { type: 'string', description: 'Events: when it starts, as ISO 8601 with a time zone. Required to publish an event. For an all-day event, use the date at midnight UTC.' },
  eventEndAt: { type: 'string', description: 'Events: when it ends, as ISO 8601 with a time zone. For an all-day event, the last day at midnight UTC.' },
  eventAllDay: { type: 'boolean', description: 'Events: true for an all-day event' },
  eventLocation: { type: 'string', description: 'Events: the venue or address, or "Online"' },
  eventUrl: { type: 'string', description: 'Events: an external registration or joining link (https://)' },
  eventRsvpEnabled: { type: 'boolean', description: 'Events: let visitors RSVP on the event page' },
  eventRsvpCapacity: { type: 'number', description: 'Events: places available; further RSVPs join a waitlist. Leave out for unlimited.' },
  eventRsvpClosesAt: { type: 'string', description: 'Events: when RSVPs close, as ISO 8601 with a time zone. Leave out to close when the event starts.' },
  eventRecurrence: {
    type: 'object',
    description: 'Events: make it repeat, from its start date. weekdays are 0 (Sunday) to 6, weekly only; until and skip are YYYY-MM-DD dates in the site\'s time zone.',
    properties: {
      freq: { type: 'string', enum: ['daily', 'weekly', 'monthly'] },
      interval: { type: 'number', description: 'Every this many days, weeks or months' },
      weekdays: { type: 'array', items: { type: 'number' } },
      until: { type: 'string' },
      skip: { type: 'array', items: { type: 'string' } },
    },
    required: ['freq', 'interval'],
  },
  eventPrice: { type: 'number', description: 'Events: price per place in major units (12.50), paid by card through Stripe. Leave out or 0 for free RSVPs.' },
  eventCurrency: { type: 'string', description: 'Events: three-letter currency code for the price, such as GBP.' },
  eventCancelHours: { type: 'number', description: 'Events: paid bookings cancelled at least this many hours before the start get their money or credits back. Leave out for any time before it starts.' },
  eventPassesAllowed: { type: 'boolean', description: 'Events: whether a paid event can be booked with a class pass. Defaults to yes.' },
}

// The registry driving `tools/list` — description + JSON-Schema `inputSchema` only.
// Actual argument validation happens per-tool in `callTool` below via each tool's own
// `*ArgsSchema.safeParse()`, matching the shape of these inputSchemas (see the co-location
// comment above).
export const MCP_TOOLS: Record<string, McpToolDefinition> = {
  list_content: {
    description: 'List pages, posts or events in the NuxFlow CMS.',
    scope: 'read:content',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', enum: ['page', 'post', 'event'], description: 'Filter by content type slug (default: page)' },
        status: { type: 'string', enum: ['draft', 'review', 'published', 'scheduled', 'archived'], description: 'Filter by publish status' },
        limit: { type: 'number', description: 'Maximum number of items to return (default: 20)' },
      },
    },
  },
  get_content: {
    description: 'Get full details of a specific page or post by its slug or ID.',
    scope: 'read:content',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The unique 26-character ULID of the content item' },
        slug: { type: 'string', description: 'The URL slug of the content item' },
      },
    },
  },
  create_content: {
    description: 'Create a new page, post or event in NuxFlow.',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'The title of the page' },
        slug: { type: 'string', description: 'The URL slug for the page' },
        content: { type: 'string', description: 'The text or HTML content' },
        type: { type: 'string', enum: ['page', 'post', 'event'], description: 'The content type slug (default: page)' },
        status: { type: 'string', enum: ['draft', 'published', 'scheduled'], description: 'The status (default: draft)' },
        ...DATE_INPUT_PROPERTIES,
      },
      required: ['title', 'slug'],
    },
  },
  update_content: {
    description: 'Update the title, content, status or dates of an existing page, post or event.',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The 26-character ULID of the content item to update' },
        title: { type: 'string', description: 'The new title' },
        slug: { type: 'string', description: 'The new slug' },
        content: { type: 'string', description: 'The new content text or HTML' },
        status: { type: 'string', enum: ['draft', 'review', 'published', 'scheduled', 'archived'], description: 'The new status' },
        ...DATE_INPUT_PROPERTIES,
      },
      required: ['id'],
    },
  },
  delete_content: {
    description: 'Permanently delete a page or post in NuxFlow.',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The unique 26-character ULID of the content item to delete' },
      },
      required: ['id'],
    },
  },
  list_taxonomies: {
    description: 'List this site\'s taxonomies (e.g. categories, tags) with their terms, as "taxonomySlug/termSlug" paths usable with set_content_terms. `contentTypes` lists the content types a taxonomy applies to (empty = all).',
    scope: 'read:content',
    inputSchema: { type: 'object', properties: {} },
  },
  create_term: {
    description: 'Create a new category, tag, or custom taxonomy term on this site (editor+ role). Returns the new term\'s id and "taxonomySlug/termSlug" path usable with set_content_terms.',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: {
        taxonomy: { type: 'string', description: 'The taxonomy slug (e.g. "category" or "tag") — see list_taxonomies' },
        name: { type: 'string', description: 'Display name of the new term (e.g. "Product Updates")' },
        slug: { type: 'string', description: 'Optional URL slug; auto-generated from name if omitted' },
        description: { type: 'string', description: 'Optional short description shown on the archive page' },
        parent: { type: 'string', description: 'Optional parent term slug (for hierarchical taxonomies only)' },
      },
      required: ['taxonomy', 'name'],
    },
  },
  set_content_terms: {
    description: 'Replace the full set of taxonomy terms (categories/tags) assigned to a page or post. Pass every term the item should have — terms not listed are removed. Use list_taxonomies to find valid term paths.',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The 26-character ULID of the content item' },
        terms: { type: 'array', items: { type: 'string' }, description: 'Term paths like "category/news" or "tag/nuxt"; an empty array clears all terms' },
      },
      required: ['id', 'terms'],
    },
  },
  get_site_settings: {
    description: 'Read the site settings an AI assistant may change: light or dark mode, accent colour, fonts, header options, the homepage search title and description, and the site name. Each comes with its allowed values.',
    scope: 'read:content',
    inputSchema: { type: 'object', properties: {} },
  },
  update_site_settings: {
    description: 'Change settings from get_site_settings (and only those). ALWAYS show the person the exact change (setting, current value, new value) and get their agreement before calling this — they are responsible for the change, and it is recorded in the site audit log as suggested by an AI assistant. Needs an API key belonging to an admin, with the manage:settings scope. Nothing is saved if any value is invalid.',
    scope: 'manage:settings',
    inputSchema: {
      type: 'object',
      properties: {
        settings: { type: 'object', description: 'Setting key → new value, e.g. {"theme.dark_mode": "dark", "theme.primary_color": "#1a7f37"}', additionalProperties: { type: ['string', 'boolean'] } },
        request: { type: 'string', description: 'What the person asked for, in their words (kept in the audit log)' },
      },
      required: ['settings'],
    },
  },
  search_content: {
    description: 'Search this site\'s published content by natural-language topic or keyword. Prefer this over list_content when you don\'t already know the exact type/slug and want to find relevant pages or posts by what they\'re about — it grounds answers in the site\'s own real content instead of guessing. Uses semantic (vector) search when the site has it configured, and falls back to keyword search otherwise.',
    scope: 'read:content',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Natural-language search query' },
        limit: { type: 'number', description: 'Maximum number of results to return (default: 10)' },
      },
      required: ['query'],
    },
  },
  ...MCP_SITE_TOOLS,
  ...MCP_BUSINESS_TOOLS,
}

/** The `tools` array returned from the `tools/list` JSON-RPC method. */
export function listToolDescriptors() {
  return Object.entries(MCP_TOOLS).map(([name, def]) => ({
    name,
    description: def.description,
    inputSchema: def.inputSchema,
  }))
}

async function listContent(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const parsed = listContentArgsSchema.safeParse(args)
  if (!parsed.success) {
    return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  }
  const typeSlug = parsed.data.type || 'page'
  const limit = Math.min(parsed.data.limit ?? 20, 50)

  const type = await getContentTypeBySlug(ctx.db, ctx.siteId, typeSlug)
  if (!type) {
    return textResult(`Error: Content type "${typeSlug}" not found.`)
  }

  const conditions = [eq(contentItems.siteId, ctx.siteId), eq(contentItems.typeId, type.id)]
  if (parsed.data.status) {
    conditions.push(eq(contentItems.status, parsed.data.status))
  }

  const items = await ctx.db.query.contentItems.findMany({
    where: and(...conditions),
    limit,
    orderBy: [desc(contentItems.updatedAt)],
    columns: { id: true, title: true, slug: true, status: true, updatedAt: true },
  })

  return textResult(JSON.stringify(items, null, 2))
}

async function getContent(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const parsed = getContentArgsSchema.safeParse(args)
  if (!parsed.success) {
    return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  }
  const { id, slug } = parsed.data

  if (!id && !slug) {
    return textResult('Error: Must provide either id or slug.')
  }

  const conditions = [eq(contentItems.siteId, ctx.siteId)]
  if (id) conditions.push(eq(contentItems.id, id))
  if (slug) conditions.push(eq(contentItems.slug, slug))

  const item = await ctx.db.query.contentItems.findFirst({
    where: and(...conditions),
  })

  if (!item) return textResult('Error: Content item not found.')
  const terms = (await getPublicItemTerms(ctx.db, ctx.siteId, item.id)).map(t => `${t.taxonomySlug}/${t.termSlug}`)
  // Never the page password's hash or a live preview link: a read key can belong to anyone
  // on the team, down to a viewer.
  const { previewToken: _previewToken, previewTokenExpiresAt: _previewTokenExpiresAt, settings, ...visible } = item
  return textResult(JSON.stringify({ ...visible, settings: settingsForEditor(settings), terms }, null, 2))
}

type ContentRow = typeof contentItems.$inferSelect

/**
 * The same follow-up the REST content routes do after a write: purge every cached URL the
 * item was or is now served at (its archives included), and bring its search vector in
 * line. Without this, unpublishing or deleting through an API key left the page in the
 * edge cache for up to an hour and its title in public semantic search.
 */
async function syncAfterContentWrite(
  ctx: McpToolContext,
  before: ContentRow | null,
  after: ContentRow | null,
  // A delete cascades the item's term links away, so its caller reads them beforehand.
  termIds?: string[],
): Promise<void> {
  // Before the purge below, which then covers the archived translation too.
  if (after?.status === 'published') await archiveReplacedTranslations(ctx.db, ctx.siteId, after)
  const rows = [before, after].filter((r): r is ContentRow => r !== null)
  const itemId = rows[0]!.id
  const [paths, termRefs] = await Promise.all([
    Promise.all(rows.map(r => itemPublicPath(ctx.db, ctx.siteId, r))),
    (termIds ? Promise.resolve(termIds) : getContentTermIds(ctx.db, itemId)).then(ids => getTermRefsWithAncestors(ctx.db, ctx.siteId, ids)),
  ])
  // A slug change through MCP 301s the old URLs like an edit in the admin does.
  const urls = before && after ? await contentUrlMoves(ctx.db, ctx.siteId, before, after) : null
  if (urls) await redirectContentMoves(ctx.db, ctx.siteId, before!.status === 'published', urls.moves)
  await purgeContentCache(ctx.event, {
    published: rows.some(r => r.status === 'published'),
    slugs: [...new Set(rows.map(r => r.slug))],
    taxonomyTerms: termRefs,
    extraPaths: [...paths, ...(urls?.moves ?? []).flatMap(m => [m.from, m.to])],
  })
  notifyIndexNow(ctx.event, ctx.db, ctx.siteId, before, after, { oldPath: paths[0], newPath: after ? paths.at(-1) : undefined, moves: urls?.moves })
  waitUntil(ctx.event, after
    ? upsertContentEmbedding(ctx.event, {
        contentItemId: after.id,
        siteId: ctx.siteId,
        title: after.title,
        excerpt: after.excerpt,
        seoDescription: after.seoDescription,
        status: after.status,
        visibility: after.visibility,
      })
    : deleteContentEmbedding(ctx.event, itemId))
  const item = after ?? before!
  queueContentHook(ctx.event, ctx.siteId, before, after, item)
  if (before && after) waitUntil(ctx.event, notifyReviewChange(ctx.event, ctx.siteId, before, after, ctx.apiKeyUserId))
  queueContentPublishedPush(ctx.event, ctx.siteId, before, after, item)
}

async function createContent(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  if (!apiKeyRoleAtLeast(ctx.apiKeyRole, 'author')) {
    return textResult(`Error: Role "${ctx.apiKeyRole}" is unauthorized to create content.`)
  }

  const parsed = createContentArgsSchema.safeParse(args)
  if (!parsed.success) {
    return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  }
  const { title, slug: slugVal, status: statusVal = 'draft' } = parsed.data
  if (!AUTHOR_SETTABLE_STATUSES.has(statusVal) && !apiKeyRoleAtLeast(ctx.apiKeyRole, 'editor')) {
    return textResult(`Error: Role "${ctx.apiKeyRole}" is unauthorized to publish content.`)
  }
  const contentVal = parsed.data.content ?? ''
  const typeSlug = parsed.data.type || 'page'

  const type = await getContentTypeBySlug(ctx.db, ctx.siteId, typeSlug)
  if (!type) {
    return textResult(`Error: Content type "${typeSlug}" not found.`)
  }

  const slugProblem = await contentSlugProblem(ctx.db, ctx.siteId, slugVal)
  if (slugProblem) return textResult(`Error: ${slugProblem}.`)

  const site = await getSiteInfo(ctx.event, ctx.siteId)
  const dateCheck = await checkContentDates(ctx.db, ctx.siteId, { ...parsed.data, status: statusVal }, { existing: null, typeSlug, timeZone: site?.timezone || 'UTC' })
  if (dateCheck.problem !== undefined) return textResult(`Error: ${dateCheck.problem}`)
  const imageProblem = inlineImageProblem(parsed.data)
  if (imageProblem) return textResult(`Error: ${imageProblem}`)

  const room = await checkPlanLimit(ctx.db, ctx.siteId, 'content')
  if (!room.allowed) return textResult(`Error: ${planLimitMessage('content', room.max ?? 0)}`)

  const newId = ulid()
  await ctx.db.insert(contentItems).values({
    id: newId,
    siteId: ctx.siteId,
    typeId: type.id,
    authorId: ctx.apiKeyUserId,
    title,
    slug: slugVal,
    status: statusVal,
    content: contentVal,
    publishedAt: statusVal === 'published' ? new Date().toISOString() : null,
    scheduledAt: parsed.data.scheduledAt ?? null,
    eventStartAt: dateCheck.dates.eventStartAt ?? null,
    eventEndAt: dateCheck.dates.eventEndAt ?? null,
    eventAllDay: parsed.data.eventAllDay ?? null,
    eventLocation: parsed.data.eventLocation ?? null,
    eventUrl: parsed.data.eventUrl ?? null,
    eventRsvpEnabled: parsed.data.eventRsvpEnabled ?? null,
    eventRsvpCapacity: parsed.data.eventRsvpCapacity ?? null,
    eventRsvpClosesAt: parsed.data.eventRsvpClosesAt ?? null,
    eventRecurrence: parsed.data.eventRecurrence ?? null,
    eventPrice: parsed.data.eventPrice ?? null,
    eventCurrency: parsed.data.eventCurrency ?? null,
    eventCancelHours: parsed.data.eventCancelHours ?? null,
    eventPassesAllowed: parsed.data.eventPassesAllowed ?? null,
  })

  await writeAuditLog(ctx.event, ctx.apiKeyUserId, {
    action: 'create',
    resource: 'content_item',
    resourceId: newId,
    after: { title, slug: slugVal, status: statusVal, typeId: type.id },
  })

  const created = await getContentItem(ctx.db, ctx.siteId, newId)
  if (created) await syncAfterContentWrite(ctx, null, created)

  return textResult(`Success: Content item successfully created with ID: ${newId}`)
}

async function updateContent(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  if (!apiKeyRoleAtLeast(ctx.apiKeyRole, 'author')) {
    return textResult(`Error: Role "${ctx.apiKeyRole}" is unauthorized to update content.`)
  }

  const parsedUpdate = updateContentArgsSchema.safeParse(args)
  if (!parsedUpdate.success) {
    return textResult(`Error: ${parsedUpdate.error.issues.map(i => i.message).join('; ')}`)
  }
  const { id } = parsedUpdate.data

  const existing = await getContentItem(ctx.db, ctx.siteId, id)
  if (!existing) {
    return textResult(`Error: Content item with ID "${id}" not found.`)
  }
  // Same rule as PATCH /api/v1/content/:id — authors only touch their own unpublished items.
  if (!canEditContentItem((ctx.apiKeyRole ?? 'viewer') as Role, ctx.apiKeyUserId, existing)) {
    return textResult(`Error: Role "${ctx.apiKeyRole}" may only update its own draft or in-review content.`)
  }

  const updates: Partial<typeof contentItems.$inferSelect> = {
    updatedAt: new Date().toISOString(),
  }
  if (parsedUpdate.data.title !== undefined) updates.title = parsedUpdate.data.title
  if (parsedUpdate.data.slug !== undefined && parsedUpdate.data.slug !== existing.slug) {
    const slugProblem = await contentSlugProblem(ctx.db, ctx.siteId, parsedUpdate.data.slug, id)
    if (slugProblem) return textResult(`Error: ${slugProblem}.`)
    updates.slug = parsedUpdate.data.slug
  }
  if (parsedUpdate.data.content !== undefined) updates.content = parsedUpdate.data.content
  if (parsedUpdate.data.status !== undefined) {
    if (!AUTHOR_SETTABLE_STATUSES.has(parsedUpdate.data.status) && !apiKeyRoleAtLeast(ctx.apiKeyRole, 'editor')) {
      return textResult(`Error: Role "${ctx.apiKeyRole}" is unauthorized to publish, schedule, or archive content.`)
    }
    updates.status = parsedUpdate.data.status
    if (parsedUpdate.data.status === 'published' && !existing.publishedAt) {
      updates.publishedAt = new Date().toISOString()
    }
  }

  const site = await getSiteInfo(ctx.event, ctx.siteId)
  const dateCheck = await checkContentDates(ctx.db, ctx.siteId, parsedUpdate.data, { existing, timeZone: site?.timezone || 'UTC' })
  if (dateCheck.problem !== undefined) return textResult(`Error: ${dateCheck.problem}`)
  const updateImageProblem = inlineImageProblem(parsedUpdate.data)
  if (updateImageProblem) return textResult(`Error: ${updateImageProblem}`)
  const { scheduledAt, eventAllDay, eventLocation, eventUrl, eventRsvpEnabled, eventRsvpCapacity, eventRsvpClosesAt, eventRecurrence, eventPrice, eventCurrency, eventCancelHours, eventPassesAllowed } = parsedUpdate.data
  Object.assign(updates, dateCheck.dates)
  for (const [key, value] of Object.entries({ scheduledAt, eventAllDay, eventLocation, eventUrl, eventRsvpEnabled, eventRsvpCapacity, eventRsvpClosesAt, eventRecurrence, eventPrice, eventCurrency, eventCancelHours, eventPassesAllowed })) {
    if (value !== undefined) Object.assign(updates, { [key]: value })
  }

  await ctx.db.update(contentItems)
    .set(updates)
    .where(scopedById(contentItems.id, id, contentItems.siteId, ctx.siteId))

  // Same as PATCH /api/v1/content/:id: bookings follow new dates or a new place.
  const timesChanged = dateCheck.dates.eventStartAt !== undefined || dateCheck.dates.eventEndAt !== undefined || eventAllDay !== undefined || eventRecurrence !== undefined
  if (timesChanged || eventLocation !== undefined) {
    waitUntil(ctx.event, reconcileBookings(ctx.event, id, { timesChanged, placeChanged: eventLocation !== undefined && eventLocation !== existing.eventLocation })
      .catch(err => console.error('[event-rsvp] Updating bookings failed:', err)))
  }

  await writeAuditLog(ctx.event, ctx.apiKeyUserId, {
    action: 'update',
    resource: 'content_item',
    resourceId: id,
    before: existing,
    after: updates,
  })

  const updated = await getContentItem(ctx.db, ctx.siteId, id)
  await syncAfterContentWrite(ctx, existing, updated ?? null)

  return textResult(`Success: Content item ${id} successfully updated.`)
}

async function deleteContent(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const parsed = deleteContentArgsSchema.safeParse(args)
  if (!parsed.success) {
    return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  }
  const { id } = parsed.data

  // Enforce editor role minimum to perform deletions
  if (!apiKeyRoleAtLeast(ctx.apiKeyRole, 'editor')) {
    return textResult(`Error: Role "${ctx.apiKeyRole}" is unauthorized to perform deletions.`)
  }

  const existing = await getContentItem(ctx.db, ctx.siteId, id)
  if (!existing) {
    return textResult(`Error: Content item with ID "${id}" not found.`)
  }
  // Same rule as PATCH /api/v1/content/:id — authors only touch their own unpublished items.
  if (!canEditContentItem((ctx.apiKeyRole ?? 'viewer') as Role, ctx.apiKeyUserId, existing)) {
    return textResult(`Error: Role "${ctx.apiKeyRole}" may only update its own draft or in-review content.`)
  }

  if (await hasPaidUpcomingBookings(ctx.db, ctx.siteId, id)) {
    return textResult('Error: This event has paid bookings still to come. Cancel its dates from the attendee list first, so people get their money back.')
  }

  const termIds = await getContentTermIds(ctx.db, id)
  await ctx.db.delete(contentItems)
    .where(scopedById(contentItems.id, id, contentItems.siteId, ctx.siteId))

  await writeAuditLog(ctx.event, ctx.apiKeyUserId, {
    action: 'delete',
    resource: 'content_item',
    resourceId: id,
    before: existing,
  })

  await syncAfterContentWrite(ctx, existing, null, termIds)

  return textResult(`Success: Content item ${id} has been permanently deleted.`)
}

async function getSiteSettings(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const parsed = getSiteSettingsArgsSchema.safeParse(args ?? {})
  if (!parsed.success) return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  const rows = await readAssistantSettings(ctx.event, ctx.siteId)
  return textResult(JSON.stringify(rows.map((r) => {
    const def: AssistantSettingDef = ASSISTANT_SETTINGS[r.key]
    return {
      key: r.key,
      label: r.label,
      value: r.value,
      allowed: def.options ? def.options.map(o => o.value) : def.kind === 'boolean' ? [true, false] : def.kind === 'color' ? 'hex colour like #1a7f37' : `text, at most ${def.max ?? 200} characters`,
    }
  }), null, 2))
}

async function updateSiteSettings(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  if (!apiKeyRoleAtLeast(ctx.apiKeyRole, 'admin')) return textResult('Error: Only an API key belonging to an admin can change site settings.')
  const parsed = updateSiteSettingsArgsSchema.safeParse(args ?? {})
  if (!parsed.success) return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  const checked = checkAssistantSettings(parsed.data.settings)
  if ('problems' in checked) return textResult(`Error: nothing was saved. ${checked.problems.join('; ')}`)
  const changes = await saveAssistantSettings(ctx.event, {
    siteId: ctx.siteId,
    userId: ctx.apiKeyUserId,
    values: checked.values,
    aiAssist: { kind: 'mcp', instruction: parsed.data.request, summary: '' },
  })
  const lines = changes.map(c => `- ${ASSISTANT_SETTINGS[c.key].label}: ${c.before} → ${c.after}`)
  return textResult(['Saved:', ...lines, 'Recorded in the audit log as suggested by an AI assistant.'].join('\n'))
}

async function listTaxonomies(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const parsed = listTaxonomiesArgsSchema.safeParse(args ?? {})
  if (!parsed.success) {
    return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  }
  const taxRows = await ctx.db.query.taxonomies.findMany({
    where: eq(taxonomies.siteId, ctx.siteId),
    columns: { id: true, slug: true, name: true, isHierarchical: true },
    orderBy: [asc(taxonomies.name)],
  })
  const termRows = taxRows.length
    ? await ctx.db.select({ taxonomyId: taxonomyTerms.taxonomyId, slug: taxonomyTerms.slug, name: taxonomyTerms.name, parentId: taxonomyTerms.parentId, id: taxonomyTerms.id })
        .from(taxonomyTerms)
        .where(inArray(taxonomyTerms.taxonomyId, taxRows.map(t => t.id)))
        .orderBy(asc(taxonomyTerms.sortOrder), asc(taxonomyTerms.name))
    : []
  const typeSlugs = await getTaxonomyContentTypeSlugs(ctx.db, ctx.siteId, taxRows.map(t => t.id))
  const slugById = new Map(termRows.map(t => [t.id, t.slug]))
  const out = taxRows.map(tax => ({
    slug: tax.slug,
    name: tax.name,
    isHierarchical: tax.isHierarchical,
    contentTypes: typeSlugs.get(tax.id) ?? [],
    terms: termRows.filter(t => t.taxonomyId === tax.id).map(t => ({
      path: `${tax.slug}/${t.slug}`,
      name: t.name,
      parent: t.parentId ? `${tax.slug}/${slugById.get(t.parentId)}` : null,
    })),
  }))
  return textResult(JSON.stringify(out, null, 2))
}

async function createTerm(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const parsed = createTermArgsSchema.safeParse(args)
  if (!parsed.success) {
    return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  }
  if (!apiKeyRoleAtLeast(ctx.apiKeyRole, 'editor')) {
    return textResult(`Error: Role "${ctx.apiKeyRole}" is unauthorized to create taxonomy terms (requires editor+).`)
  }
  const { taxonomy: taxSlug, name, description, parent: parentSlug } = parsed.data
  const tax = await ctx.db.query.taxonomies.findFirst({
    where: and(eq(taxonomies.siteId, ctx.siteId), eq(taxonomies.slug, taxSlug)),
  })
  if (!tax) return textResult(`Error: Taxonomy "${taxSlug}" not found. Use list_taxonomies to see valid taxonomies.`)

  const slug = slugify(parsed.data.slug || name)
  if (!slug) return textResult('Error: Could not derive a valid URL slug — provide an explicit slug.')

  const dup = await ctx.db.query.taxonomyTerms.findFirst({
    where: and(eq(taxonomyTerms.taxonomyId, tax.id), eq(taxonomyTerms.slug, slug)),
    columns: { id: true },
  })
  if (dup) return textResult(`Error: A term with slug "${slug}" already exists in "${taxSlug}".`)

  let parentId: string | null = null
  if (parentSlug) {
    if (!tax.isHierarchical) return textResult(`Error: Taxonomy "${taxSlug}" is flat and does not support parent terms.`)
    const parentRow = await ctx.db.query.taxonomyTerms.findFirst({
      where: and(eq(taxonomyTerms.taxonomyId, tax.id), eq(taxonomyTerms.slug, parentSlug)),
      columns: { id: true },
    })
    if (!parentRow) return textResult(`Error: Parent term "${parentSlug}" not found in "${taxSlug}".`)
    parentId = parentRow.id
  }

  const id = ulid()
  await ctx.db.insert(taxonomyTerms).values({
    id,
    taxonomyId: tax.id,
    name,
    slug,
    description: description ?? null,
    parentId,
  })

  await writeAuditLog(ctx.event, ctx.apiKeyUserId, {
    action: 'create',
    resource: 'taxonomy_term',
    resourceId: id,
    after: { taxonomy: taxSlug, name, slug, parentId },
  })

  return textResult(JSON.stringify({ id, path: `${taxSlug}/${slug}`, name, slug }, null, 2))
}

async function setContentTerms(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const parsed = setContentTermsArgsSchema.safeParse(args)
  if (!parsed.success) {
    return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  }
  if (!apiKeyRoleAtLeast(ctx.apiKeyRole, 'author')) {
    return textResult(`Error: Role "${ctx.apiKeyRole}" is unauthorized to edit content.`)
  }
  const { id, terms } = parsed.data
  const existing = await getContentItem(ctx.db, ctx.siteId, id)
  if (!existing) return textResult(`Error: Content item with ID "${id}" not found.`)
  // Same rule as PUT /api/v1/content/:id/terms — authors only touch their own unpublished items.
  if (!canEditContentItem((ctx.apiKeyRole ?? 'viewer') as Role, ctx.apiKeyUserId, existing)) {
    return textResult(`Error: Role "${ctx.apiKeyRole}" may only update its own draft or in-review content.`)
  }

  const wanted = [...new Set(terms)]
  const siteTerms = wanted.length
    ? await ctx.db.select({ id: taxonomyTerms.id, path: sql<string>`${taxonomies.slug} || '/' || ${taxonomyTerms.slug}` })
        .from(taxonomyTerms)
        .innerJoin(taxonomies, eq(taxonomies.id, taxonomyTerms.taxonomyId))
        .where(eq(taxonomies.siteId, ctx.siteId))
    : []
  const idByPath = new Map(siteTerms.map(t => [t.path, t.id]))
  const unknown = wanted.filter(p => !idByPath.has(p))
  if (unknown.length) return textResult(`Error: Unknown term(s): ${unknown.join(', ')}. Use list_taxonomies to see valid terms.`)
  const termIds = wanted.map(p => idByPath.get(p)!)

  const previous = await getContentTermIds(ctx.db, id)
  const [clearTerms, ...insertTerms] = replaceContentTermsStatements(ctx.db, id, termIds)
  await ctx.db.batch([clearTerms!, ...insertTerms])
  await writeAuditLog(ctx.event, ctx.apiKeyUserId, {
    action: 'update_terms',
    resource: 'content_item',
    resourceId: id,
    before: { termIds: previous },
    after: { termIds },
  })
  await purgeContentCache(ctx.event, {
    published: existing.status === 'published',
    slugs: [existing.slug],
    taxonomyTerms: await getTermRefsWithAncestors(ctx.db, ctx.siteId, [...new Set([...previous, ...termIds])]),
  })

  return textResult(`Success: Content item ${id} now has ${termIds.length} term(s).`)
}

async function searchContent(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const parsed = searchContentArgsSchema.safeParse(args)
  if (!parsed.success) {
    return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  }
  const { query } = parsed.data
  const limit = Math.min(parsed.data.limit ?? 10, 20)

  const semantic = await semanticSearch(ctx.event, ctx.siteId, query, limit, 'team')
  if (semantic !== null) {
    if (!semantic.length) return textResult('No matching content found.')
    return textResult(JSON.stringify(semantic.map(m => ({ id: m.contentItemId, title: m.title, score: m.score })), null, 2))
  }

  // No Vectorize index configured on this deployment — fall back to FTS5 keyword search
  // over the same published/public corpus (see search.get.ts), so this tool always works
  // regardless of whether the site has set up semantic search.
  const hits = await searchIndex(ctx.db, ctx.siteId, query, limit)
  if (!hits.length) return textResult('No matching content found.')
  return textResult(JSON.stringify(hits.map(h => ({ id: h.contentItemId, title: h.title })), null, 2))
}

/**
 * Dispatches a `tools/call` request to the named tool's implementation, after checking
 * the calling API key's declared scope covers what the tool needs (a ceiling on top of
 * the issuing user's site role — see apiKeyRoleAtLeast above for the role half of this).
 * Returns the MCP `result` payload directly (never throws for a business-logic failure —
 * those come back as `{ content: [{ type: 'text', text: 'Error: ...' }] }`, matching how
 * every tool here always has, so a client sees a normal tool result either way).
 */
export async function callTool(name: string, args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const def = MCP_TOOLS[name]
  if (!def) {
    return withErrorFlag(textResult(`Error: Unknown tool "${name}"`))
  }

  if (!hasApiKeyScope(ctx.event, def.scope)) {
    return withErrorFlag(textResult(`Error: This API key does not have the "${def.scope}" scope required for "${name}".`))
  }

  try {
    return withErrorFlag(await runTool(name, args, ctx))
  } catch (err) {
    // A shared helper's HTTP refusal (a plan limit, storage_required, a 404) is a tool
    // result the assistant can act on, not a protocol failure. (Any other throw still
    // becomes a JSON-RPC internal error in mcp.ts, with the same message.)
    if (httpErrorStatus(err) !== undefined) return withErrorFlag(textResult(`Error: ${errorMessage(err)}`))
    throw err
  }
}

async function runTool(name: string, args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  switch (name) {
    case 'list_content': return listContent(args, ctx)
    case 'get_content': return getContent(args, ctx)
    case 'create_content': return createContent(args, ctx)
    case 'update_content': return updateContent(args, ctx)
    case 'delete_content': return deleteContent(args, ctx)
    case 'search_content': return searchContent(args, ctx)
    case 'list_taxonomies': return listTaxonomies(args, ctx)
    case 'create_term': return createTerm(args, ctx)
    case 'set_content_terms': return setContentTerms(args, ctx)
    case 'get_site_settings': return getSiteSettings(args, ctx)
    case 'update_site_settings': return updateSiteSettings(args, ctx)
    default: return (await callSiteTool(name, args, ctx)) ?? (await callBusinessTool(name, args, ctx)) ?? textResult(`Error: Unknown tool "${name}"`)
  }
}

/** MCP's `isError` flag, so clients can tell a refusal from a result. */
function withErrorFlag(result: McpToolResult): McpToolResult {
  return result.content[0]?.text.startsWith('Error') ? { ...result, isError: true } : result
}

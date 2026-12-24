import { afterContentWrite, type ContentRow } from './content-after-write'
import { z } from 'zod'
import { and, asc, eq, desc, inArray, ne, sql } from 'drizzle-orm'
import { deleteContentPermanently, moveToTrash, TRASH_DAYS, trashRedirectTarget } from './content-trash'
import { ulid } from 'ulid'
import { checkPlanLimit, planLimitMessage } from './hosting-plans'
import { contentItems, contentRevisions, contentTypes, forms, membershipTiers, taxonomies, taxonomyTerms, users } from '@nuxflow/db/schema'
import { ASSISTANT_SETTINGS, type AssistantSettingDef } from '../../shared/lib/assistant'
import { checkAssistantSettings, readAssistantSettings, saveAssistantSettings } from './assistant-settings'
import { hasApiKeyScope, canEditContentItem, AUTHOR_SETTABLE_STATUSES, type Role } from './permissions'
import { deriveVisibilityFromSettings, getContentItem, getContentTypeBySlug } from './content-queries'
import { promoteAllWaitlists } from './event-rsvp/seats'
import { reconcileBookings } from './event-rsvp/organiser'
import { listEventResources } from './event-resources'
import { scopedById } from './db-helpers'
import { writeAuditLog } from './audit'
import { semanticSearch } from './embeddings'
import { searchIndex } from './search'
import { purgeContentCache } from './edge-cache'
import { waitUntil } from './cf-env'
import { checkContentDates, contentDateFields, sameInstant } from './content-dates'
import { contentPageFields } from './content-seo-fields'
import { checkFieldValues, fieldDefsForType } from './content-type-fields'
import { defaultProductInput, planProductSave, productInputSchema } from './products'
import { assertDemoAllowsContent } from './demo-mode'
import { inlineImageProblem } from './inline-images'
import { getSiteInfo } from './site-info'
import { PAGE_PASSWORD_MAX_LENGTH, resolvePageSettings, settingsForEditor } from './page-password'
import { errorMessage, httpErrorStatus } from './errors'
import { MCP_SITE_TOOLS, callSiteTool } from './mcp-site-tools'
import { MCP_BUSINESS_TOOLS, callBusinessTool } from './mcp-business-tools'
import { MCP_ASSISTANT_TOOLS, callAssistantTool } from './mcp-assistant-tools'
import { MCP_STRUCTURE_TOOLS, callStructureTool } from './mcp-structure-tools'
import { apiKeyRoleAtLeast, textResult, toolJsonResult, type McpToolContext, type McpToolDefinition, type McpToolResult } from './mcp-common'
import { contentSlugProblem, getContentTermIds, getPublicItemTerms, getTaxonomyContentTypeSlugs, getTermRefsWithAncestors, replaceContentTermsStatements } from './taxonomy'
import { slugify } from '../../shared/lib/slug'
import { parseEpisode, EPISODE_TYPES } from '../../shared/lib/podcast'
import { MCP_CONTENT_DESCRIPTION, MCP_CONTENT_FORMAT_PROPERTY, MCP_CONTENT_FORMATS, normalizeMcpContent, siteGlobalBlocksFor } from './mcp-content'
import { toolAnnotations } from './mcp-guidance'
import { mcpItemLinks } from './mcp-links'
import { getContentDraft, getContentDraftForEditor, saveContentDraft } from './content-drafts'
import { issuePreviewLink } from './preview-link'
import { canWriteInternalNote, INTERNAL_NOTE_MAX, internalNoteForEditor, saveInternalNote } from './content-internal-note'
import { agentBlockCatalog, agentBlockDetail, agentPageOutline, applyAgentPageEdits, MAX_AGENT_PAGE_EDITS, type AgentPageEdit } from '@nuxflow/canvas/ai'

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

const customFieldsSchema = z.record(
  z.string(),
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(z.string()),
    z.object({ id: z.string(), title: z.string(), path: z.string() }),
    z.array(z.record(z.string(), z.union([z.string(), z.number()]))),
  ]),
).nullable().optional()

const contentAccessAndMetaFields = {
  seoTitle: z.string().max(200).nullish(),
  seoDescription: z.string().max(500).nullish(),
  ...contentPageFields,
  featuredImage: z.string().max(2048).nullish(),
  featuredImageAlt: z.string().max(500).nullish(),
  access: z.enum(['public', 'members', 'password']).optional(),
  tierIds: z.array(z.string().min(1)).max(50).optional(),
  pagePassword: z.string().max(PAGE_PASSWORD_MAX_LENGTH).optional(),
  fields: customFieldsSchema,
  locale: z.string().trim().min(2).max(10).optional(),
  sourceItemId: z.string().min(1).nullish(),
  product: productInputSchema.optional(),
  podcast: z.object({
    audioUrl: z.string().max(2048),
    duration: z.string().max(12).optional(),
    episode: z.number().int().positive().max(99_999).nullish(),
    season: z.number().int().positive().max(99_999).nullish(),
    explicit: z.boolean().optional(),
    artwork: z.string().max(2048).optional(),
    episodeType: z.enum(EPISODE_TYPES as unknown as ['full', 'trailer', 'bonus']).optional(),
  }).nullish(),
  intakeFormId: z.string().min(1).max(40).nullish(),
}

const listContentArgsSchema = z.object({
  type: z.string().min(1).optional(),
  status: CONTENT_STATUS.optional(),
  locale: z.string().trim().min(2).max(10).optional(),
  limit: z.coerce.number().int().positive().optional(),
  offset: z.coerce.number().int().min(0).optional(),
})

const getContentArgsSchema = z.object({
  id: z.string().min(1).optional(),
  slug: z.string().min(1).optional(),
})

const createContentArgsSchema = z.object({
  title: z.string().min(1).max(500),
  slug: z.string().min(1).max(500),
  content: z.unknown().optional(),
  contentFormat: z.enum(MCP_CONTENT_FORMATS).optional(),
  type: z.string().min(1).optional(),
  status: CONTENT_STATUS.optional(),
  ...contentAccessAndMetaFields,
  ...contentDateFields,
})

const updateContentArgsSchema = z.object({
  id: z.string().min(1),
  expectedVersion: z.number().int().positive().optional(),
  target: z.enum(['draft', 'live']).optional(),
  expectedDraftVersion: z.number().int().positive().optional(),
  changeSummary: z.string().trim().max(2000).optional(),
  title: z.string().min(1).max(500).optional(),
  slug: z.string().min(1).max(500).optional(),
  content: z.unknown().optional(),
  contentFormat: z.enum(MCP_CONTENT_FORMATS).optional(),
  status: CONTENT_STATUS.optional(),
  ...contentAccessAndMetaFields,
  ...contentDateFields,
})

const listContentTypesArgsSchema = z.object({})

const listRevisionsArgsSchema = z.object({
  id: z.string().min(1),
  limit: z.coerce.number().int().positive().max(50).optional(),
})

const createTranslationArgsSchema = z.object({
  sourceId: z.string().min(1),
  locale: z.string().trim().min(2).max(10),
  title: z.string().min(1).max(500),
  slug: z.string().min(1).max(500),
  content: z.unknown().optional(),
  contentFormat: z.enum(MCP_CONTENT_FORMATS).optional(),
  excerpt: z.string().max(2000).nullish(),
  seoTitle: z.string().max(200).nullish(),
  seoDescription: z.string().max(500).nullish(),
  status: CONTENT_STATUS.optional(),
})

const updateTermArgsSchema = z.object({
  taxonomy: z.string().min(1).max(100),
  slug: z.string().trim().min(1).max(100),
  name: z.string().trim().min(1).max(100).optional(),
  newSlug: z.string().trim().min(1).max(100).optional(),
  description: z.string().max(1000).nullable().optional(),
  parent: z.string().trim().max(100).nullable().optional(),
})

const deleteTermArgsSchema = z.object({
  taxonomy: z.string().min(1).max(100),
  slug: z.string().trim().min(1).max(100),
})

const deleteContentArgsSchema = z.object({
  id: z.string().min(1),
  permanent: z.boolean().optional(),
  redirectTo: trashRedirectTarget.optional(),
  gone: z.boolean().optional(),
}).refine(a => !(a.redirectTo && a.gone), 'Choose redirectTo or gone, not both')

const searchContentArgsSchema = z.object({
  query: z.string().min(1).max(500),
  limit: z.coerce.number().int().positive().optional(),
})

const listTaxonomiesArgsSchema = z.object({})
const listMembershipTiersArgsSchema = z.object({})
const createPreviewLinkArgsSchema = z.object({ id: z.string().min(1) })
const setTeamNoteArgsSchema = z.object({ id: z.string().min(1), note: z.string().max(INTERNAL_NOTE_MAX).nullable() })
const listCanvasBlocksArgsSchema = z.object({ type: z.string().max(100).optional() })
const getCanvasPageArgsSchema = z.object({ id: z.string().min(1).max(40), version: z.enum(['working', 'live']).optional() })
const editCanvasPageArgsSchema = z.object({
  id: z.string().min(1).max(40),
  edits: z.array(z.object({
    op: z.enum(['update', 'insert', 'remove', 'move']),
    id: z.string().max(64).optional(),
    props: z.record(z.string(), z.unknown()).optional(),
    block: z.object({ type: z.string().min(1).max(100), props: z.record(z.string(), z.unknown()).optional(), children: z.record(z.string(), z.array(z.unknown())).optional() }).optional(),
    after: z.string().max(64).optional(),
    parent: z.string().max(64).optional(),
    slot: z.string().max(40).optional(),
  })).min(1).max(MAX_AGENT_PAGE_EDITS),
  expectedVersion: z.number().int().positive().optional(),
  expectedDraftVersion: z.number().int().positive().optional(),
  target: z.enum(['draft', 'live']).optional(),
  changeSummary: z.string().trim().max(2000).optional(),
})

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

// Advertised on create_content and update_content alongside SEO, access, custom fields, language and product.
const CONTENT_META_PROPERTIES = {
  excerpt: { type: ['string', 'null'], description: 'Short summary shown on listings and feeds' },
  seoTitle: { type: ['string', 'null'], description: 'Custom <title> for search engines (max 200 chars)' },
  seoDescription: { type: ['string', 'null'], description: 'Meta description for search engines (max 500 chars)' },
  ogImage: { type: ['string', 'null'], description: 'The item\'s main image URL: shown as its featured image on the page and in listings, and used when it is shared (Open Graph / X card). Use a URL from list_media or upload_media.' },
  featuredImage: { type: ['string', 'null'], description: 'Same as ogImage (the featured image URL); ogImage wins if both are sent. null removes the image.' },
  featuredImageAlt: { type: ['string', 'null'], description: 'Alt text for the featured image: what it shows, for screen readers and search engines. Leave out to use the media library\'s.' },
  canonicalUrl: { type: ['string', 'null'], description: 'Canonical http(s) URL if syndicated from elsewhere' },
  focusKeyword: { type: ['string', 'null'], description: 'Primary SEO focus keyword' },
  metaRobots: { type: ['string', 'null'], enum: ['index,follow', 'noindex,follow', 'noindex,nofollow', 'index,nofollow', null] },
  allowComments: { type: ['boolean', 'null'], description: 'Override whether visitors may comment on this item' },
  access: { type: 'string', enum: ['public', 'members', 'password'], description: 'Who can view this item (default: public)' },
  tierIds: { type: 'array', items: { type: 'string' }, description: 'When access is "members": the membership tier a visitor needs, as an id from list_membership_tiers. Only the first id is used; an empty list = any member.' },
  pagePassword: { type: 'string', description: 'When access is "password", the password visitors enter to unlock the page' },
  fields: { type: ['object', 'null'], description: 'Custom field values keyed by field key (see list_content_types)' },
  locale: { type: 'string', description: 'Language code such as "en", "fr", "es" (defaults to site locale)' },
  sourceItemId: { type: ['string', 'null'], description: 'ID of the original item when creating/linking a translation' },
  product: { type: 'object', description: 'For type "product": product options, variants, price, SKU and stock' },
  podcast: {
    type: ['object', 'null'],
    description: 'For a podcast episode (items of the content type chosen in Settings → Podcast): the audio file and episode details. null removes it.',
    properties: {
      audioUrl: { type: 'string', description: 'The audio file: an https URL or a site path from the media library' },
      duration: { type: 'string', description: 'Length as "45:10" or "1:02:03"' },
      episode: { type: 'number' },
      season: { type: 'number' },
      explicit: { type: 'boolean' },
      artwork: { type: 'string', description: 'Episode artwork URL (square)' },
      episodeType: { type: 'string', enum: [...EPISODE_TYPES] },
    },
    required: ['audioUrl'],
  },
  intakeFormId: { type: ['string', 'null'], description: 'Events and appointment pages: the id of a form people fill in when they book (list_forms shows them; it needs the read:personal scope). null removes it.' },
}

// Advertised on create_content and update_content, alongside contentDateFields above.
const DATE_INPUT_PROPERTIES = {
  scheduledAt: { type: 'string', description: 'When to publish, as ISO 8601 with a time zone (e.g. "2027-07-15T17:00:00Z"). Required when status is "scheduled".' },
  unpublishAt: { type: ['string', 'null'], description: 'When to take a published item off the site (it becomes archived), as ISO 8601 with a time zone. Must be in the future; null removes it. Not for the homepage.' },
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
      overrides: {
        type: 'object',
        description: 'One date changed, keyed by its YYYY-MM-DD date: startTime/endTime as HH:mm on the site\'s clock (timed series only; a new start alone keeps the length), location, teacherId, roomId (null = none that day). Send the whole set: dates left out go back to normal. People booked on a changed date are told.',
        additionalProperties: {
          type: 'object',
          properties: {
            startTime: { type: 'string' },
            endTime: { type: 'string' },
            location: { type: ['string', 'null'] },
            teacherId: { type: ['string', 'null'] },
            roomId: { type: ['string', 'null'] },
          },
        },
      },
    },
    required: ['freq', 'interval'],
  },
  eventPrice: { type: 'number', description: 'Events: price per place in major units (12.50), paid by card through Stripe. Leave out or 0 for free RSVPs.' },
  eventCurrency: { type: 'string', description: 'Events: three-letter currency code for the price, such as GBP.' },
  eventRsvpCloseHours: { type: 'number', description: 'Events: bookings close this many hours before each date starts (works for repeating events too). Leave out or 0 to stay open until it starts.' },
  eventStatus: { type: 'string', enum: ['scheduled', 'postponed', 'cancelled'], description: 'Events: "postponed" or "cancelled" shows that on the page, in listings and calendar files, and stops new bookings. It doesn’t refund anyone: that’s Cancel event on the attendee list in the admin.' },
  eventCancelHours: { type: 'number', description: 'Events: paid bookings cancelled at least this many hours before the start get their money or credits back. Leave out for any time before it starts.' },
  eventPassesAllowed: { type: 'boolean', description: 'Events: whether a paid event can be booked with a class pass. Defaults to yes.' },
  eventPassCredits: { type: 'number', description: 'Events: how many sessions a class pass pays per place (for a longer class or workshop). Leave out for 1.' },
  eventTeacherId: { type: 'string', description: 'Events: the teacher\'s id, from list_teachers_and_rooms. Null to clear.' },
  eventRoomId: { type: 'string', description: 'Events: the room\'s id, from list_teachers_and_rooms. Null to clear. Its places cap the event\'s, and two live events can\'t use a room at the same time (refused with the clashing event named).' },
  eventReminderHours: { type: 'number', description: 'Events: the reminder email goes out this many hours before each date. Leave out for 24; 0 for no reminder.' },
  eventSecondReminderHours: { type: 'number', description: 'Events: an optional second, closer reminder this many hours before each date (less than eventReminderHours). Leave out or 0 for none.' },
}

// The registry driving `tools/list` — description + JSON-Schema `inputSchema` only.
// Actual argument validation happens per-tool in `callTool` below via each tool's own
// `*ArgsSchema.safeParse()`, matching the shape of these inputSchemas (see the co-location
// comment above).
export const MCP_TOOLS: Record<string, McpToolDefinition> = {
  list_content: {
    description: 'List pages, posts, events, products, or custom content types in the NuxFlow CMS, with pagination and optional status/locale filters.',
    scope: 'read:content',
    inputSchema: {
      type: 'object',
      properties: {
        type: { type: 'string', description: 'Content type slug (e.g. "page", "post", "event", "product", any custom type from list_content_types, or "all" for every type; default: "page")' },
        status: { type: 'string', enum: ['draft', 'review', 'published', 'scheduled', 'archived'], description: 'Filter by publish status' },
        locale: { type: 'string', description: 'Filter by language code (e.g. "en", "fr")' },
        limit: { type: 'number', description: 'Maximum number of items to return (default: 20, max: 50)' },
        offset: { type: 'number', description: 'Number of items to skip for pagination (default: 0)' },
      },
    },
  },
  list_content_types: {
    description: 'List all content types configured on this site (built-in and custom), including their custom field definitions.',
    scope: 'read:content',
    inputSchema: { type: 'object', properties: {} },
  },
  get_content: {
    description: 'Get full details of a specific page, post, or custom content item by its slug or ID, including its version (send it back as expectedVersion with update_content), its adminUrl and liveUrl, and — for editors on a published item — any workingCopy (unpublished changes waiting for a person to publish: its version and the fields it changes, which take the place of the live ones).',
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
    description: 'Create a new page, post, event, product, or custom content type item in NuxFlow.',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'The title of the item' },
        slug: { type: 'string', description: 'The URL slug for the item' },
        content: { type: ['string', 'object'], description: MCP_CONTENT_DESCRIPTION },
        contentFormat: MCP_CONTENT_FORMAT_PROPERTY,
        type: { type: 'string', description: 'Content type slug (default: "page"; see list_content_types)' },
        status: { type: 'string', enum: ['draft', 'review', 'published', 'scheduled', 'archived'], description: 'The status (default: draft)' },
        ...CONTENT_META_PROPERTIES,
        ...DATE_INPUT_PROPERTIES,
      },
      required: ['title', 'slug'],
    },
  },
  update_content: {
    description: 'Update an existing content item: title, slug, content, status, excerpt, SEO, images, access, custom fields, language, product or dates. On a PUBLISHED item the changes are saved as a working copy by default: the live page doesn\'t change until a person reviews them in the admin and clicks Update (send the adminUrl from the reply, and a create_preview_link link, to the person). Changes to items that aren\'t live are saved straight away.',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The 26-character ULID of the content item to update' },
        target: { type: 'string', enum: ['draft', 'live'], description: 'Published items only. "draft" (the default) saves a working copy for a person to publish; "live" changes the live page now — only when the person has asked for that. Taking a page off the site (a status other than published) is always live.' },
        expectedDraftVersion: { type: 'number', description: 'The workingCopy.version from get_content, so you don\'t overwrite changes someone saved to the working copy since you read it.' },
        changeSummary: { type: 'string', description: 'One or two sentences on what you changed and why, shown to the person who publishes a working copy and kept in the audit log.' },
        expectedVersion: { type: 'number', description: 'The item\'s version from get_content. If someone has saved it since, nothing is changed and you are told the current version: get_content again and redo your change on what is there now. Strongly recommended when changing content.' },
        title: { type: 'string', description: 'The new title' },
        slug: { type: 'string', description: 'The new slug' },
        content: { type: ['string', 'object'], description: `${MCP_CONTENT_DESCRIPTION} Replaces the whole body.` },
        contentFormat: MCP_CONTENT_FORMAT_PROPERTY,
        status: { type: 'string', enum: ['draft', 'review', 'published', 'scheduled', 'archived'], description: 'The new status' },
        ...CONTENT_META_PROPERTIES,
        ...DATE_INPUT_PROPERTIES,
      },
      required: ['id'],
    },
  },
  list_revisions: {
    description: 'List saved revisions (milestones and autosaves) for a content item, newest first.',
    scope: 'read:content',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The 26-character ULID of the content item' },
        limit: { type: 'number', description: 'Maximum revisions to return (default: 20, max: 50)' },
      },
      required: ['id'],
    },
  },
  create_translation: {
    description: 'Create a translation of an existing content item in another language, linked to the source item.',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: {
        sourceId: { type: 'string', description: 'The ID of the source content item to translate' },
        locale: { type: 'string', description: 'Target language code (e.g. "fr", "es", "de")' },
        title: { type: 'string', description: 'Translated title' },
        slug: { type: 'string', description: 'URL slug for the translation' },
        content: { type: ['string', 'object'], description: `Translated body (defaults to copying the source's). ${MCP_CONTENT_DESCRIPTION}` },
        contentFormat: MCP_CONTENT_FORMAT_PROPERTY,
        excerpt: { type: ['string', 'null'] },
        seoTitle: { type: ['string', 'null'] },
        seoDescription: { type: ['string', 'null'] },
        status: { type: 'string', enum: ['draft', 'review', 'published', 'scheduled', 'archived'], description: 'Status (default: draft)' },
      },
      required: ['sourceId', 'locale', 'title', 'slug'],
    },
  },
  delete_content: {
    description: 'Move a page or post to the Trash (with its translations). It is off the site at once and deleted for good after 30 days; it can be restored from Admin → Content → Trash until then. Pass permanent: true, or delete an item already in the Trash, to delete it for good now.',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The unique 26-character ULID of the content item to delete' },
        permanent: { type: 'boolean', description: 'Delete for good instead of moving to the Trash (default false)' },
        redirectTo: { type: 'string', description: 'For a published page moved to the Trash: send its address (and the addresses of its translations) to this page with a 301 — a site path like /offers or an http(s) URL. Leave out for a plain 404.' },
        gone: { type: 'boolean', description: 'For a published page moved to the Trash: answer 410 Gone at its address, telling search engines it was removed on purpose.' },
      },
      required: ['id'],
    },
  },
  list_teachers_and_rooms: {
    description: 'List this site\'s teachers and rooms (Admin → Teachers and rooms) with their ids, for eventTeacherId / eventRoomId on create_content and update_content. A room\'s capacity caps the places of an event held there; hidden ones can\'t be picked for another event.',
    scope: 'read:content',
    inputSchema: { type: 'object', properties: {} },
  },
  create_preview_link: {
    description: 'Get a private preview link for an item that a person can open without signing in (valid for 48 hours, renewed each time). For a published item with a working copy it shows the working copy, so the person can check your changes before publishing them.',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'The 26-character ULID of the content item' } },
      required: ['id'],
    },
  },
  set_team_note: {
    description: 'Write the team note on a content item: the one shared note the team sees in the editor (never on the site). It replaces the note that is there; send null or "" to clear it. Use it to leave the person a message about the item ("I rewrote the intro, please check the prices"). Editors note any item, authors their own. Doesn\'t change the page or its version.',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The 26-character ULID of the content item' },
        note: { type: ['string', 'null'], description: `The note, up to ${INTERNAL_NOTE_MAX} characters. Read the current one with get_content (teamNote) first if you mean to add to it.` },
      },
      required: ['id', 'note'],
    },
  },
  list_canvas_blocks: {
    description: 'List the blocks a Canvas page can be built from. Without `type`: every block with its type, name, what it is for and whether it suits AI-written pages. With `type`: that block\'s settings (key, kind, how to write the value, choices), its defaults and an example ready to put in a page\'s blocks.',
    scope: 'read:content',
    inputSchema: {
      type: 'object',
      properties: { type: { type: 'string', description: 'A block type such as "canvas-hero", for its settings' } },
    },
  },
  get_canvas_page: {
    description: 'Read a Canvas page block by block, to change it with edit_canvas_page: each block\'s id, type and settings (very long text is cut short and marked), with blocks inside Columns under their slot. On a published page an editor sees its working copy (unpublished changes) when there is one; version: "live" shows the live page. Also gives the version numbers to send back.',
    scope: 'read:content',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The content item id' },
        version: { type: 'string', enum: ['working', 'live'], description: 'Default: the working copy when there is one' },
      },
      required: ['id'],
    },
  },
  edit_canvas_page: {
    description: 'Change some blocks of a Canvas page without resending the whole page. Read it with get_canvas_page first. Each edit: {op: "update", id, props} changes only the settings you send; {op: "insert", block: {type, props, children?}, after?, parent?, slot?} adds a block after the block with id `after` (left out = the start), on the page or in a Columns block\'s slot (parent + slot, e.g. "col1"); {op: "remove", id}; {op: "move", id, after?, parent?, slot?}. The edits are applied in order and are all-or-nothing. Settings are checked like update_content\'s (list_canvas_blocks with a type shows them); anything invalid keeps its old value and is listed. On a published page the result goes into the working copy for a person to publish, unless target: "live". Send expectedVersion (and expectedDraftVersion when there\'s a working copy) from get_canvas_page.',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The content item id' },
        edits: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              op: { type: 'string', enum: ['update', 'insert', 'remove', 'move'] },
              id: { type: 'string', description: 'update/remove/move: the block\'s id' },
              props: { type: 'object', description: 'update: the settings to change' },
              block: { type: 'object', description: 'insert: {type, props?, children?}' },
              after: { type: 'string', description: 'insert/move: the id of the block it goes after, in the same list' },
              parent: { type: 'string', description: 'insert/move: a Columns block to put it in' },
              slot: { type: 'string', description: 'insert/move: the parent\'s slot, e.g. col1' },
            },
            required: ['op'],
          },
        },
        expectedVersion: { type: 'number' },
        expectedDraftVersion: { type: 'number' },
        target: { type: 'string', enum: ['draft', 'live'] },
        changeSummary: { type: 'string', description: 'One line on what you changed and why, shown to the person reviewing' },
      },
      required: ['id', 'edits'],
    },
  },
  list_membership_tiers: {
    description: 'List the site\'s membership tiers (id, name, price, billing interval, whether it is on sale), for tierIds when access is "members".',
    scope: 'read:content',
    inputSchema: { type: 'object', properties: {} },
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
  update_term: {
    description: 'Edit an existing taxonomy term\'s name, slug, description, or parent (editor+ role).',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: {
        taxonomy: { type: 'string', description: 'The taxonomy slug (e.g. "category")' },
        slug: { type: 'string', description: 'Current slug of the term to edit' },
        name: { type: 'string', description: 'New display name' },
        newSlug: { type: 'string', description: 'New URL slug' },
        description: { type: ['string', 'null'], description: 'New description, or null to clear' },
        parent: { type: ['string', 'null'], description: 'Parent term slug (hierarchical taxonomies only), or null for top-level' },
      },
      required: ['taxonomy', 'slug'],
    },
  },
  delete_term: {
    description: 'Delete a taxonomy term from this site (editor+ role). Child terms move up to top-level.',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: {
        taxonomy: { type: 'string', description: 'The taxonomy slug (e.g. "category")' },
        slug: { type: 'string', description: 'Slug of the term to delete' },
      },
      required: ['taxonomy', 'slug'],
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
  ...MCP_ASSISTANT_TOOLS,
  ...MCP_STRUCTURE_TOOLS,
}

/** The `tools` array returned from the `tools/list` JSON-RPC method. */
export function listToolDescriptors() {
  return Object.entries(MCP_TOOLS).map(([name, def]) => {
    const { title, ...annotations } = toolAnnotations(name, def)
    return {
      name,
      title,
      description: def.description,
      inputSchema: def.inputSchema,
      annotations: { title, ...annotations },
    }
  })
}

async function listContent(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const parsed = listContentArgsSchema.safeParse(args)
  if (!parsed.success) {
    return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  }
  const typeSlug = parsed.data.type || 'page'
  const limit = Math.min(parsed.data.limit ?? 20, 50)
  const offset = parsed.data.offset ?? 0

  const conditions = [eq(contentItems.siteId, ctx.siteId)]
  if (typeSlug !== 'all') {
    const type = await getContentTypeBySlug(ctx.db, ctx.siteId, typeSlug)
    if (!type) {
      return textResult(`Error: Content type "${typeSlug}" not found. Use list_content_types to see available types.`)
    }
    conditions.push(eq(contentItems.typeId, type.id))
  }
  if (parsed.data.status) {
    conditions.push(eq(contentItems.status, parsed.data.status))
  }
  else {
    conditions.push(ne(contentItems.status, 'trashed'))
  }
  if (parsed.data.locale) {
    conditions.push(eq(contentItems.locale, parsed.data.locale))
  }

  const items = await ctx.db
    .select({
      id: contentItems.id,
      title: contentItems.title,
      slug: contentItems.slug,
      status: contentItems.status,
      locale: contentItems.locale,
      typeSlug: contentTypes.slug,
      updatedAt: contentItems.updatedAt,
    })
    .from(contentItems)
    .innerJoin(contentTypes, eq(contentTypes.id, contentItems.typeId))
    .where(and(...conditions))
    .orderBy(desc(contentItems.updatedAt), desc(contentItems.id))
    .limit(limit)
    .offset(offset)

  return textResult(JSON.stringify(items, null, 2))
}

async function listContentTypes(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  if (!apiKeyRoleAtLeast(ctx.apiKeyRole, 'author')) {
    return textResult(`Error: Role "${ctx.apiKeyRole}" is unauthorized to list content types.`)
  }
  const parsed = listContentTypesArgsSchema.safeParse(args ?? {})
  if (!parsed.success) {
    return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  }
  const rows = await ctx.db.query.contentTypes.findMany({
    where: eq(contentTypes.siteId, ctx.siteId),
    orderBy: [asc(contentTypes.name)],
    columns: { id: true, slug: true, name: true, singularName: true, isBuiltIn: true, schema: true },
  })
  const out = rows.map(t => ({
    id: t.id,
    slug: t.slug,
    name: t.name,
    singularName: t.singularName,
    isBuiltIn: t.isBuiltIn,
    fields: Array.isArray((t.schema as { fields?: unknown } | null)?.fields)
      ? (t.schema as { fields: unknown[] }).fields
      : [],
  }))
  return textResult(JSON.stringify(out, null, 2))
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
  const { previewToken: _previewToken, previewTokenExpiresAt: _previewTokenExpiresAt, settings, internalNote: _internalNote, internalNoteBy: _internalNoteBy, internalNoteAt: _internalNoteAt, ...visible } = item
  const links = await mcpItemLinks(ctx, item)
  // Unpublished changes to a live page, as the REST GET gives them to editors.
  const draft = item.status === 'published' && apiKeyRoleAtLeast(ctx.apiKeyRole, 'editor')
    ? await getContentDraftForEditor(ctx.db, ctx.siteId, item.id)
    : null
  const workingCopy = draft
    ? {
        version: draft.version,
        basedOnVersion: draft.baseVersion,
        savedBy: draft.authorName,
        updatedAt: draft.updatedAt,
        changes: (({ aiAssist: _aiAssist, ...rest }) => rest.settings !== undefined ? { ...rest, settings: settingsForEditor(rest.settings as Record<string, unknown> | null) } : rest)(draft.data),
      }
    : null
  // The team note, as the editor shows it (GET /content/:id); canNote = set_team_note works.
  const teamNote = await internalNoteForEditor(ctx.db, item)
  const canNote = canWriteInternalNote((ctx.apiKeyRole ?? 'viewer') as Role, ctx.apiKeyUserId, item)
  return textResult(JSON.stringify({ ...visible, settings: settingsForEditor(settings), terms, ...links, workingCopy, teamNote, canNote }, null, 2))
}

/** The shared follow-up to a content write (server/utils/content-after-write.ts). */
function syncAfterContentWrite(ctx: McpToolContext, before: ContentRow | null, after: ContentRow | null, termIds?: string[]): Promise<void> {
  return afterContentWrite(ctx.event, ctx.db, ctx.siteId, before, after, {
    actorUserId: ctx.apiKeyUserId,
    termIds,
    videosOnlyUploadedBy: apiKeyRoleAtLeast(ctx.apiKeyRole, 'editor') ? undefined : ctx.apiKeyUserId,
  })
}

type SettingsInput = {
  featuredImageAlt?: string | null
  access?: 'public' | 'members' | 'password'
  tierIds?: string[]
  podcast?: Record<string, unknown> | null
  intakeFormId?: string | null
}

/**
 * The item's `settings` after this call's changes, the way the editor stores them:
 * `featuredImage` is the image's alt text and focal point (the image is `ogImage`),
 * `podcast` an episode, `intakeFormId` a form of this site. Undefined = nothing to change.
 */
async function buildSettingsPatch(
  ctx: McpToolContext,
  existingSettings: Record<string, unknown> | null | undefined,
  input: SettingsInput,
): Promise<{ settings: Record<string, unknown> | undefined } | { problem: string }> {
  const touched = (['featuredImageAlt', 'access', 'tierIds', 'podcast', 'intakeFormId'] as const).some(k => input[k] !== undefined)
  if (!touched) return { settings: undefined }
  const next: Record<string, unknown> = { ...(existingSettings ?? {}) }
  // Older MCP writes put the image URL here, where nothing reads it.
  if (typeof next.featuredImage === 'string') delete next.featuredImage

  if (input.featuredImageAlt !== undefined) {
    const meta = next.featuredImage && typeof next.featuredImage === 'object' ? next.featuredImage as Record<string, unknown> : { focalX: null, focalY: null }
    const alt = (input.featuredImageAlt ?? '').trim()
    if (alt || meta.focalX != null) next.featuredImage = { ...meta, alt }
    else delete next.featuredImage
  }
  if (input.access !== undefined) next.access = input.access
  if (input.tierIds !== undefined) {
    delete next.tierIds
    if (input.tierIds.length > 0) {
      const tier = await ctx.db.query.membershipTiers.findFirst({
        where: and(eq(membershipTiers.id, input.tierIds[0]!), eq(membershipTiers.siteId, ctx.siteId)),
        columns: { id: true },
      })
      if (!tier) return { problem: `Membership tier "${input.tierIds[0]}" not found. Use list_membership_tiers to see the site's tiers.` }
      next.access = `tier:${tier.id}`
    }
  }
  if (input.podcast !== undefined) {
    if (input.podcast === null) delete next.podcast
    else {
      const episode = parseEpisode({ podcast: input.podcast })
      if (!episode) return { problem: 'podcast.audioUrl must be an https URL or a site path such as /_nuxflow/media/....' }
      next.podcast = episode
    }
  }
  if (input.intakeFormId !== undefined) {
    if (input.intakeFormId === null) delete next.intakeFormId
    else {
      const form = await ctx.db.query.forms.findFirst({
        where: and(eq(forms.id, input.intakeFormId), eq(forms.siteId, ctx.siteId)),
        columns: { id: true },
      })
      if (!form) return { problem: `Form "${input.intakeFormId}" not found. Use list_forms to see the site's forms.` }
      next.intakeFormId = form.id
    }
  }
  return { settings: next }
}

/** `featuredImage` is another name for `ogImage`, the item's one image. */
function mainImage(input: { ogImage?: string | null; featuredImage?: string | null }): string | null | undefined {
  if (input.ogImage !== undefined) return input.ogImage
  if (input.featuredImage === undefined) return undefined
  return input.featuredImage || null
}

/** `baseContent`: stored content the new item's Canvas blocks come from (a translation's original). */
async function createContent(args: unknown, ctx: McpToolContext, opts: { baseContent?: unknown } = {}): Promise<McpToolResult> {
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
  if (parsed.data.unpublishAt && !apiKeyRoleAtLeast(ctx.apiKeyRole, 'editor')) {
    return textResult(`Error: Role "${ctx.apiKeyRole}" is unauthorized to set a take-down date.`)
  }
  const normalized = normalizeMcpContent(parsed.data.content ?? '', parsed.data.contentFormat, { existing: opts.baseContent, globalBlocks: await siteGlobalBlocksFor(ctx.db, ctx.siteId, parsed.data.content) })
  if ('problem' in normalized) return textResult(`Error: ${normalized.problem}`)
  const contentVal = normalized.content
  assertDemoAllowsContent(ctx.event, contentVal)
  const typeSlug = parsed.data.type || 'page'

  const type = await getContentTypeBySlug(ctx.db, ctx.siteId, typeSlug)
  if (!type) {
    return textResult(`Error: Content type "${typeSlug}" not found. Use list_content_types to see available types.`)
  }

  if (parsed.data.sourceItemId) {
    const source = await getContentItem(ctx.db, ctx.siteId, parsed.data.sourceItemId)
    if (!source) return textResult(`Error: Source item "${parsed.data.sourceItemId}" not found.`)
  }

  const slugProblem = await contentSlugProblem(ctx.db, ctx.siteId, slugVal)
  if (slugProblem) return textResult(`Error: ${slugProblem}.`)

  const site = await getSiteInfo(ctx.event, ctx.siteId)
  const dateCheck = await checkContentDates(ctx.db, ctx.siteId, { ...parsed.data, status: statusVal }, { existing: null, typeSlug, sourceItemId: parsed.data.sourceItemId ?? undefined, timeZone: site?.timezone || 'UTC' })
  if (dateCheck.problem !== undefined) return textResult(`Error: ${dateCheck.problem}`)
  const imageProblem = inlineImageProblem({ ...parsed.data, content: contentVal })
  if (imageProblem) return textResult(`Error: ${imageProblem}`)

  const settingsPatch = await buildSettingsPatch(ctx, null, parsed.data)
  if ('problem' in settingsPatch) return textResult(`Error: ${settingsPatch.problem}`)
  const resolvedSettings = await resolvePageSettings(settingsPatch.settings, null, parsed.data.pagePassword)
  const visibility = deriveVisibilityFromSettings(resolvedSettings)
  const fieldValues = parsed.data.fields
    ? checkFieldValues(await fieldDefsForType(ctx.db, ctx.siteId, type.id), parsed.data.fields, statusVal === 'published')
    : null

  const room = await checkPlanLimit(ctx.db, ctx.siteId, 'content')
  if (!room.allowed) return textResult(`Error: ${planLimitMessage('content', room.max ?? 0)}`)

  const newId = ulid()
  const productPlan = type.slug === 'product' && !parsed.data.sourceItemId
    ? await planProductSave(ctx.event, ctx.db, ctx.siteId, newId, parsed.data.product ?? defaultProductInput(ulid()))
    : null

  const insertItem = ctx.db.insert(contentItems).values({
    id: newId,
    siteId: ctx.siteId,
    typeId: type.id,
    authorId: ctx.apiKeyUserId,
    title,
    slug: slugVal,
    status: statusVal,
    visibility,
    content: contentVal,
    excerpt: parsed.data.excerpt ?? null,
    seoTitle: parsed.data.seoTitle ?? null,
    seoDescription: parsed.data.seoDescription ?? null,
    ogImage: mainImage(parsed.data) ?? null,
    canonicalUrl: parsed.data.canonicalUrl ?? null,
    focusKeyword: parsed.data.focusKeyword ?? null,
    metaRobots: parsed.data.metaRobots ?? null,
    allowComments: parsed.data.allowComments ?? null,
    settings: resolvedSettings ?? null,
    fields: fieldValues,
    locale: parsed.data.locale || site?.locale || 'en',
    sourceItemId: parsed.data.sourceItemId ?? null,
    publishedAt: statusVal === 'published' ? new Date().toISOString() : null,
    scheduledAt: parsed.data.scheduledAt ?? null,
    unpublishAt: parsed.data.unpublishAt ?? null,
    eventStartAt: dateCheck.dates.eventStartAt ?? null,
    eventEndAt: dateCheck.dates.eventEndAt ?? null,
    eventAllDay: parsed.data.eventAllDay ?? null,
    eventLocation: parsed.data.eventLocation ?? null,
    eventUrl: parsed.data.eventUrl ?? null,
    eventRsvpEnabled: parsed.data.eventRsvpEnabled ?? null,
    eventRsvpCapacity: parsed.data.eventRsvpCapacity ?? null,
    eventRsvpClosesAt: parsed.data.eventRsvpClosesAt ?? null,
    eventRsvpCloseHours: parsed.data.eventRsvpCloseHours || null,
    eventStatus: parsed.data.eventStatus && parsed.data.eventStatus !== 'scheduled' ? parsed.data.eventStatus : null,
    eventRecurrence: parsed.data.eventRecurrence ?? null,
    eventPrice: parsed.data.eventPrice ?? null,
    eventCurrency: parsed.data.eventCurrency ?? null,
    eventCancelHours: parsed.data.eventCancelHours ?? null,
    eventPassesAllowed: parsed.data.eventPassesAllowed ?? null,
    eventPassCredits: parsed.data.eventPassCredits ?? null,
    eventTeacherId: parsed.data.eventTeacherId ?? null,
    eventRoomId: parsed.data.eventRoomId ?? null,
    eventReminderHours: parsed.data.eventReminderHours ?? null,
    eventSecondReminderHours: parsed.data.eventSecondReminderHours ?? null,
  })

  if (productPlan?.statements.length) {
    await ctx.db.batch([insertItem, ...productPlan.statements])
  }
  else {
    await insertItem
  }

  await writeAuditLog(ctx.event, ctx.apiKeyUserId, {
    action: 'create',
    resource: 'content_item',
    resourceId: newId,
    after: { title, slug: slugVal, status: statusVal, typeId: type.id },
  })

  const created = await getContentItem(ctx.db, ctx.siteId, newId)
  if (created) await syncAfterContentWrite(ctx, null, created)

  const links = created ? await mcpItemLinks(ctx, created) : null
  return textResult([
    `Success: Content item successfully created with ID: ${newId}`,
    `Version: ${created?.version ?? 1}`,
    ...(links ? [`Admin: ${links.adminUrl}`] : []),
    ...(links?.liveUrl ? [`Live: ${links.liveUrl}`] : []),
    ...adjustedLines(normalized.notes),
  ].join('\n'))
}

/** What the Canvas check changed in the page that was sent, for the reply. */
function adjustedLines(notes: string[] | undefined): string[] {
  if (!notes?.length) return []
  const shown = notes.slice(0, 20)
  return ['Adjusted:', ...shown.map(n => `- ${n}`), ...(notes.length > shown.length ? [`- …and ${notes.length - shown.length} more`] : [])]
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
  if (existing.status === 'trashed') {
    return textResult('Error: This item is in the Trash. Restore it from Admin → Content → Trash first.')
  }
  // Same rule as PATCH /api/v1/content/:id — authors only touch their own unpublished items.
  if (!canEditContentItem((ctx.apiKeyRole ?? 'viewer') as Role, ctx.apiKeyUserId, existing)) {
    return textResult(`Error: Role "${ctx.apiKeyRole}" may only update its own draft or in-review content.`)
  }
  // Same optimistic lock as the REST PATCH: someone saved since the caller read it.
  if (parsedUpdate.data.expectedVersion !== undefined && parsedUpdate.data.expectedVersion !== existing.version) {
    return textResult(`Error: This item has been changed since you read it (you sent version ${parsedUpdate.data.expectedVersion}; it is now version ${existing.version}). Nothing was saved. Read it again with get_content and make your change on the current version.`)
  }

  // A published item's changes go to its working copy (content-drafts.ts) unless the caller
  // asks for the live page: an assistant proposes, a person publishes from the editor.
  // Taking it off the site is a live change, as in the REST PATCH.
  const { target, expectedDraftVersion, changeSummary } = parsedUpdate.data
  const isLive = existing.status === 'published'
  const leavesPublished = isLive && parsedUpdate.data.status !== undefined && parsedUpdate.data.status !== 'published'
  if (target === 'draft' && leavesPublished) {
    return textResult('Error: Taking a page off the site changes the live page, so it can\'t go into a working copy. Send the status change with target "live".')
  }
  const toWorkingCopy = isLive && !leavesPublished && target !== 'live'
  if (toWorkingCopy && parsedUpdate.data.pagePassword !== undefined) {
    return textResult('Error: A new page password can\'t wait in a working copy. Send it with target "live", or let the person set it in the admin.')
  }
  const workingCopy = isLive ? await getContentDraft(ctx.db, ctx.siteId, id) : null
  if (toWorkingCopy && workingCopy && expectedDraftVersion !== undefined && workingCopy.version !== expectedDraftVersion) {
    return textResult(`Error: The working copy has been changed since you read it (you sent version ${expectedDraftVersion}; it is now version ${workingCopy.version}). Nothing was saved. Read it again with get_content.`)
  }
  // What the change is made on: the working copy's settings when there is one.
  const baseSettings = ((toWorkingCopy ? workingCopy?.data.settings : undefined) ?? existing.settings) as Record<string, unknown> | null

  // Every write moves the version on, so the admin editor (which saves with
  // expectedVersion) notices this change instead of saving over it.
  const updates: Partial<typeof contentItems.$inferSelect> = {
    updatedAt: new Date().toISOString(),
    version: existing.version + 1,
  }
  if (parsedUpdate.data.title !== undefined) updates.title = parsedUpdate.data.title
  if (parsedUpdate.data.slug !== undefined && parsedUpdate.data.slug !== existing.slug) {
    const slugProblem = await contentSlugProblem(ctx.db, ctx.siteId, parsedUpdate.data.slug, id)
    if (slugProblem) return textResult(`Error: ${slugProblem}.`)
    updates.slug = parsedUpdate.data.slug
  }
  let contentNotes: string[] | undefined
  if (parsedUpdate.data.content !== undefined) {
    // A Canvas page's blocks keep what they had in the version the change is made on.
    const base = toWorkingCopy ? (workingCopy?.data.content ?? existing.content) : existing.content
    const normalized = normalizeMcpContent(parsedUpdate.data.content, parsedUpdate.data.contentFormat, { existing: base, globalBlocks: await siteGlobalBlocksFor(ctx.db, ctx.siteId, parsedUpdate.data.content) })
    if ('problem' in normalized) return textResult(`Error: ${normalized.problem}`)
    assertDemoAllowsContent(ctx.event, normalized.content)
    updates.content = normalized.content
    contentNotes = normalized.notes
  }
  if (parsedUpdate.data.status !== undefined) {
    if (!AUTHOR_SETTABLE_STATUSES.has(parsedUpdate.data.status) && !apiKeyRoleAtLeast(ctx.apiKeyRole, 'editor')) {
      return textResult(`Error: Role "${ctx.apiKeyRole}" is unauthorized to publish, schedule, or archive content.`)
    }
    updates.status = parsedUpdate.data.status
    if (parsedUpdate.data.status === 'published' && !existing.publishedAt) {
      updates.publishedAt = new Date().toISOString()
    }
  }

  // Meta / SEO / language fields
  if (parsedUpdate.data.excerpt !== undefined) updates.excerpt = parsedUpdate.data.excerpt
  if (parsedUpdate.data.seoTitle !== undefined) updates.seoTitle = parsedUpdate.data.seoTitle
  if (parsedUpdate.data.seoDescription !== undefined) updates.seoDescription = parsedUpdate.data.seoDescription
  const nextImage = mainImage(parsedUpdate.data)
  if (nextImage !== undefined) updates.ogImage = nextImage
  if (parsedUpdate.data.canonicalUrl !== undefined) updates.canonicalUrl = parsedUpdate.data.canonicalUrl
  if (parsedUpdate.data.focusKeyword !== undefined) updates.focusKeyword = parsedUpdate.data.focusKeyword
  if (parsedUpdate.data.metaRobots !== undefined) updates.metaRobots = parsedUpdate.data.metaRobots
  if (parsedUpdate.data.allowComments !== undefined) updates.allowComments = parsedUpdate.data.allowComments
  if (parsedUpdate.data.locale !== undefined) updates.locale = parsedUpdate.data.locale
  if (parsedUpdate.data.sourceItemId !== undefined) {
    if (parsedUpdate.data.sourceItemId) {
      if (parsedUpdate.data.sourceItemId === id) return textResult('Error: An item cannot be a translation of itself.')
      const source = await getContentItem(ctx.db, ctx.siteId, parsedUpdate.data.sourceItemId)
      if (!source) return textResult(`Error: Source item "${parsedUpdate.data.sourceItemId}" not found.`)
    }
    updates.sourceItemId = parsedUpdate.data.sourceItemId
  }

  // Settings (featured image alt text, access/tierIds/pagePassword, podcast, intake form)
  const settingsPatch = await buildSettingsPatch(ctx, baseSettings, parsedUpdate.data)
  if ('problem' in settingsPatch) return textResult(`Error: ${settingsPatch.problem}`)
  if (settingsPatch.settings !== undefined || parsedUpdate.data.pagePassword !== undefined) {
    const resolved = await resolvePageSettings(settingsPatch.settings ?? baseSettings ?? undefined, existing.settings as Record<string, unknown> | null, parsedUpdate.data.pagePassword)
    updates.settings = resolved ?? null
    updates.visibility = deriveVisibilityFromSettings(resolved)
  }

  // Custom fields
  if (parsedUpdate.data.fields !== undefined) {
    const nextStatus = updates.status ?? existing.status
    updates.fields = parsedUpdate.data.fields
      ? checkFieldValues(await fieldDefsForType(ctx.db, ctx.siteId, existing.typeId), parsedUpdate.data.fields, nextStatus === 'published')
      : null
  }

  const site = await getSiteInfo(ctx.event, ctx.siteId)
  const dateCheck = await checkContentDates(ctx.db, ctx.siteId, parsedUpdate.data, { existing, timeZone: site?.timezone || 'UTC' })
  if (dateCheck.problem !== undefined) return textResult(`Error: ${dateCheck.problem}`)
  const updateImageProblem = inlineImageProblem({ ...parsedUpdate.data, content: updates.content })
  if (updateImageProblem) return textResult(`Error: ${updateImageProblem}`)
  const { scheduledAt, unpublishAt, eventAllDay, eventLocation, eventUrl, eventRsvpEnabled, eventRsvpCapacity, eventRsvpClosesAt, eventRsvpCloseHours, eventStatus, eventRecurrence, eventPrice, eventCurrency, eventCancelHours, eventPassesAllowed, eventPassCredits, eventReminderHours, eventSecondReminderHours, eventTeacherId, eventRoomId } = parsedUpdate.data
  if (unpublishAt !== undefined && !sameInstant(unpublishAt, existing.unpublishAt) && !apiKeyRoleAtLeast(ctx.apiKeyRole, 'editor')) {
    return textResult(`Error: Role "${ctx.apiKeyRole}" is unauthorized to set a take-down date.`)
  }
  Object.assign(updates, dateCheck.dates)
  for (const [key, value] of Object.entries({ scheduledAt, unpublishAt, eventAllDay, eventLocation, eventUrl, eventRsvpEnabled, eventRsvpCapacity, eventRsvpClosesAt, eventRsvpCloseHours, eventStatus, eventRecurrence, eventPrice, eventCurrency, eventCancelHours, eventPassesAllowed, eventPassCredits, eventReminderHours, eventSecondReminderHours, eventTeacherId, eventRoomId })) {
    if (value !== undefined) Object.assign(updates, { [key]: value })
  }

  if (toWorkingCopy) {
    return saveMcpWorkingCopy(ctx, existing, workingCopy, updates, {
      product: parsedUpdate.data.product,
      changeSummary,
      notes: contentNotes,
    })
  }

  // Product options/variants update (only on non-translation product items)
  let productPlan: Awaited<ReturnType<typeof planProductSave>> | null = null
  if (parsedUpdate.data.product && !existing.sourceItemId) {
    const itemType = await ctx.db.query.contentTypes.findFirst({
      where: and(eq(contentTypes.id, existing.typeId), eq(contentTypes.siteId, ctx.siteId)),
      columns: { slug: true },
    })
    if (itemType?.slug === 'product') {
      productPlan = await planProductSave(ctx.event, ctx.db, ctx.siteId, id, parsedUpdate.data.product)
    }
  }

  const updateStmt = ctx.db.update(contentItems)
    .set(updates)
    .where(scopedById(contentItems.id, id, contentItems.siteId, ctx.siteId))

  if (productPlan?.statements.length) {
    await ctx.db.batch([updateStmt, ...productPlan.statements])
  }
  else {
    await updateStmt
  }

  // Same as PATCH /api/v1/content/:id: bookings follow new dates or a new place.
  const timesChanged = dateCheck.dates.eventStartAt !== undefined || dateCheck.dates.eventEndAt !== undefined || eventAllDay !== undefined || eventRecurrence !== undefined
  const placeChanged = (eventLocation !== undefined && eventLocation !== existing.eventLocation) || (eventRoomId !== undefined && eventRoomId !== existing.eventRoomId)
  if ((eventRoomId !== undefined && eventRoomId !== existing.eventRoomId) || eventRecurrence !== undefined) {
    waitUntil(ctx.event, promoteAllWaitlists(ctx.event, id).catch(err => console.error('[event-rsvp] Waitlist update failed:', err)))
  }
  if (timesChanged || placeChanged) {
    waitUntil(ctx.event, reconcileBookings(ctx.event, id, { timesChanged, placeChanged, previousRecurrence: eventRecurrence !== undefined ? existing.eventRecurrence ?? null : undefined })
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

  const links = await mcpItemLinks(ctx, updated ?? existing)
  return textResult([
    `Success: Content item ${id} successfully updated.`,
    `Version: ${updated?.version ?? existing.version + 1}`,
    `Admin: ${links.adminUrl}`,
    ...(links.liveUrl ? [`Live: ${links.liveUrl}`] : []),
    // Its fields would replace these changes when a person publishes it.
    ...(workingCopy && !leavesPublished ? ['Note: this page also has a working copy with unpublished changes. If it changes the same fields, publishing it will replace what you just changed — tell the person.'] : []),
    ...adjustedLines(contentNotes),
  ].join('\n'))
}

/** Settings as kept in a working copy: never the page password's hash (the live row keeps it). */
function settingsForWorkingCopy(settings: unknown): unknown {
  if (!settings || typeof settings !== 'object') return settings
  const { passwordHash: _passwordHash, ...rest } = settings as Record<string, unknown>
  return rest
}

/**
 * Saves update_content's changes into the item's working copy — the same `content_drafts`
 * row the editor uses, in the shape of a REST PATCH body, so the editor shows them and its
 * Update applies them with every check and follow-up a live save has. The live row, cache,
 * search, bookings and hooks are untouched. The working copy carries `aiAssist`, so the
 * person's Update is recorded as an AI-assisted change they reviewed.
 */
async function saveMcpWorkingCopy(
  ctx: McpToolContext,
  existing: ContentRow,
  workingCopy: Awaited<ReturnType<typeof getContentDraft>>,
  updates: Partial<typeof contentItems.$inferSelect>,
  extra: { product?: unknown; changeSummary?: string; notes?: string[] },
): Promise<McpToolResult> {
  // Only the server sets these; a working copy never changes the status.
  const { updatedAt: _updatedAt, version: _version, publishedAt: _publishedAt, visibility: _visibility, status: _status, ...pageFields } = updates
  const changes: Record<string, unknown> = { ...pageFields }
  if ('settings' in changes) changes.settings = settingsForWorkingCopy(changes.settings)
  if (extra.product !== undefined) changes.product = extra.product
  if (Object.keys(changes).length === 0) return textResult('Error: Nothing to change was sent.')

  const data = {
    ...(workingCopy?.data ?? {}),
    ...changes,
    aiAssist: { kind: 'mcp', instruction: '', summary: extra.changeSummary ?? '' },
  }
  const saved = await saveContentDraft(ctx.db, {
    siteId: ctx.siteId,
    itemId: existing.id,
    authorId: ctx.apiKeyUserId,
    data,
    liveVersion: workingCopy?.baseVersion ?? existing.version,
    // The version just read: a save landing in between (the editor autosaving) wins.
    expectedDraftVersion: workingCopy?.version,
  })
  if (!saved.ok) {
    return textResult(`Error: Someone saved the working copy at the same moment (it is now version ${saved.currentVersion}). Nothing was saved. Read it again with get_content and redo your change.`)
  }
  await writeAuditLog(ctx.event, ctx.apiKeyUserId, {
    action: saved.created ? 'start_draft' : 'update_draft',
    resource: 'content_item',
    resourceId: existing.id,
    after: { fields: Object.keys(changes), via: 'mcp', ...(extra.changeSummary ? { summary: extra.changeSummary } : {}) },
  })

  const links = await mcpItemLinks(ctx, existing)
  return textResult([
    `Success: Saved as a working copy of ${existing.id}. The live page hasn't changed.`,
    `Working copy version: ${saved.version}`,
    `Version: ${existing.version}`,
    `Review and publish: ${links.adminUrl} (the person checks the changes and clicks Update)`,
    ...(links.liveUrl ? [`Live: ${links.liveUrl}`] : []),
    'Use create_preview_link for a link that shows the page with these changes.',
    ...adjustedLines(extra.notes),
  ].join('\n'))
}

async function deleteContent(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const parsed = deleteContentArgsSchema.safeParse(args)
  if (!parsed.success) {
    return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  }
  const { id, permanent, redirectTo, gone } = parsed.data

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

  // The same rules and follow-ups as DELETE /api/v1/content/:id (content-trash.ts); a
  // refusal (homepage, paid bookings, live downloads) comes back as its message.
  try {
    if (permanent || existing.status === 'trashed') {
      await deleteContentPermanently(ctx.event, ctx.db, ctx.siteId, id, ctx.apiKeyUserId)
      return textResult(`Success: Content item ${id} has been permanently deleted.`)
    }
    const addressRule = gone ? { statusCode: 410 as const } : redirectTo ? { to: redirectTo, statusCode: 301 as const } : undefined
    const { ids, redirected } = await moveToTrash(ctx.event, ctx.db, ctx.siteId, id, ctx.apiKeyUserId, { addressRule })
    const extra = ids.length > 1 ? ` with ${ids.length - 1} translation${ids.length === 2 ? '' : 's'}` : ''
    const rule = redirected.length ? ` ${redirected.join(', ')} now ${gone ? 'answer 410 Gone' : `redirect to ${redirectTo}`}.` : ''
    return textResult(`Success: Content item ${id} moved to the Trash${extra}.${rule} It is deleted for good after ${TRASH_DAYS} days unless restored in Admin → Content → Trash.`)
  }
  catch (err) {
    return textResult(`Error: ${(err as { message?: string }).message ?? 'Could not delete it.'}`)
  }
}

async function getSiteSettings(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  if (!apiKeyRoleAtLeast(ctx.apiKeyRole, 'admin')) return textResult('Error: Only an API key belonging to an admin can read site settings.')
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

async function createPreviewLink(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  if (!apiKeyRoleAtLeast(ctx.apiKeyRole, 'author')) return textResult(`Error: Role "${ctx.apiKeyRole}" is unauthorized to make preview links.`)
  const parsed = createPreviewLinkArgsSchema.safeParse(args ?? {})
  if (!parsed.success) return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  const item = await getContentItem(ctx.db, ctx.siteId, parsed.data.id)
  if (!item || item.status === 'trashed') return textResult('Error: Content item not found.')
  // Same rule as the editor's Preview button (content/[id]/preview-link.post.ts).
  if (!canEditContentItem((ctx.apiKeyRole ?? 'viewer') as Role, ctx.apiKeyUserId, item)) {
    return textResult(`Error: Role "${ctx.apiKeyRole}" may only preview its own draft or in-review content.`)
  }
  const { url, expiresAt } = await issuePreviewLink(ctx.event, ctx.db, ctx.siteId, item, ctx.apiKeyUserId)
  return toolJsonResult({ url, expiresAt, showsWorkingCopy: item.status === 'published' && Boolean(await getContentDraft(ctx.db, ctx.siteId, item.id)) })
}

async function setTeamNote(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  if (!apiKeyRoleAtLeast(ctx.apiKeyRole, 'author')) return textResult(`Error: Role "${ctx.apiKeyRole}" is unauthorized to write team notes.`)
  const parsed = setTeamNoteArgsSchema.safeParse(args ?? {})
  if (!parsed.success) return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  const item = await getContentItem(ctx.db, ctx.siteId, parsed.data.id)
  if (!item) return textResult('Error: Content item not found.')
  if (item.status === 'trashed') return textResult('Error: This item is in the Trash, so its note can\'t be changed.')
  // Same rules and audit entry as the editor's note (PATCH { internalNote }).
  const note = await saveInternalNote(ctx.event, ctx.db, ctx.siteId, item, ctx.apiKeyUserId, (ctx.apiKeyRole ?? 'viewer') as Role, parsed.data.note)
  return toolJsonResult({ id: item.id, teamNote: note })
}

function listCanvasBlocks(args: unknown): McpToolResult {
  const parsed = listCanvasBlocksArgsSchema.safeParse(args ?? {})
  if (!parsed.success) return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  if (parsed.data.type) {
    const detail = agentBlockDetail(parsed.data.type)
    return detail ? toolJsonResult(detail) : textResult(`Error: No block "${parsed.data.type}". Call list_canvas_blocks without a type for the list.`)
  }
  return toolJsonResult({
    blocks: agentBlockCatalog(),
    howTo: 'A Canvas page is {"type":"canvas","blocks":[{"id","type","props","children"?}]}. Call list_canvas_blocks with a type for its settings. '
      + 'Keep the ids of blocks you read; a new block can leave id out. Blocks marked suggested: false are usually set up by a person.',
  })
}

/** A Canvas page's stored content as an object, or null when it isn't a Canvas page. */
function canvasDoc(content: unknown): { blocks: unknown[] } & Record<string, unknown> | null {
  let value = content
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return null
    }
  }
  const doc = value as { type?: unknown; blocks?: unknown } | null
  return doc && doc.type === 'canvas' && Array.isArray(doc.blocks) ? doc as { blocks: unknown[] } & Record<string, unknown> : null
}

async function getCanvasPage(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const parsed = getCanvasPageArgsSchema.safeParse(args ?? {})
  if (!parsed.success) return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  const item = await getContentItem(ctx.db, ctx.siteId, parsed.data.id)
  if (!item || item.status === 'trashed') return textResult(`Error: Content item "${parsed.data.id}" not found.`)
  // Working copies are editors' business, as in get_content.
  const draft = item.status === 'published' && parsed.data.version !== 'live' && apiKeyRoleAtLeast(ctx.apiKeyRole, 'editor')
    ? await getContentDraft(ctx.db, ctx.siteId, item.id)
    : null
  const fromDraft = draft?.data.content !== undefined ? canvasDoc(draft.data.content) : null
  const doc = fromDraft ?? canvasDoc(item.content)
  if (!doc) return textResult('Error: This isn\'t a Canvas page. Change its text with update_content.')
  return toolJsonResult({
    id: item.id,
    title: item.title,
    status: item.status,
    showing: fromDraft ? 'working copy' : 'live',
    version: item.version,
    ...(draft ? { workingCopyVersion: draft.version } : {}),
    blocks: agentPageOutline(doc.blocks),
    howTo: 'Change it with edit_canvas_page, addressing blocks by id. Send only the settings you change; never paste back a value marked "cut short".',
  })
}

async function editCanvasPage(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const parsed = editCanvasPageArgsSchema.safeParse(args ?? {})
  if (!parsed.success) return textResult(`Error: ${parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
  const { id, edits, target, expectedVersion, expectedDraftVersion, changeSummary } = parsed.data
  const item = await getContentItem(ctx.db, ctx.siteId, id)
  if (!item) return textResult(`Error: Content item with ID "${id}" not found.`)

  // The edits are made on what update_content will save onto: the working copy of a
  // published page unless the change is for the live page.
  const workingCopy = item.status === 'published' && target !== 'live' ? await getContentDraft(ctx.db, ctx.siteId, id) : null
  const base = (workingCopy?.data.content !== undefined ? canvasDoc(workingCopy.data.content) : null) ?? canvasDoc(item.content)
  if (!base) return textResult('Error: This isn\'t a Canvas page. Change its text with update_content.')

  const applied = applyAgentPageEdits(base.blocks, edits as AgentPageEdit[], { newId: ulid })
  if ('problem' in applied) return textResult(`Error: ${applied.problem} Nothing was saved.`)

  // Saved by update_content's own path: role and version checks, working copy, page
  // check (checkAgentCanvasBlocks), audit and follow-ups. Pinning the working copy we
  // edited stops a save landing in between from being overwritten.
  const result = await updateContent({
    id,
    content: { ...base, type: 'canvas', blocks: applied.blocks },
    target,
    expectedVersion,
    expectedDraftVersion: expectedDraftVersion ?? workingCopy?.version,
    changeSummary,
  }, ctx)
  const first = result.content[0]
  if (!first || first.type !== 'text' || !first.text.startsWith('Success')) return result
  return textResult([first.text, 'Changes:', ...applied.changes.map(c => `- ${c}`)].join('\n'))
}

async function listMembershipTiers(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const parsed = listMembershipTiersArgsSchema.safeParse(args ?? {})
  if (!parsed.success) return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  const rows = await ctx.db.query.membershipTiers.findMany({
    where: eq(membershipTiers.siteId, ctx.siteId),
    columns: { id: true, name: true, description: true, price: true, currency: true, interval: true, isActive: true },
    orderBy: [asc(membershipTiers.price), asc(membershipTiers.name)],
  })
  if (!rows.length) return textResult('This site has no membership tiers. Use access "members" with no tierIds for any signed-in member.')
  return toolJsonResult({ tiers: rows.map(({ isActive, ...t }) => ({ ...t, onSale: isActive })) })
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

async function updateTerm(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const parsed = updateTermArgsSchema.safeParse(args)
  if (!parsed.success) return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  if (!apiKeyRoleAtLeast(ctx.apiKeyRole, 'editor')) {
    return textResult(`Error: Role "${ctx.apiKeyRole}" is unauthorized to edit taxonomy terms (requires editor+).`)
  }
  const { taxonomy: taxSlug, slug: currentSlug, name, newSlug, description, parent } = parsed.data
  const tax = await ctx.db.query.taxonomies.findFirst({
    where: and(eq(taxonomies.siteId, ctx.siteId), eq(taxonomies.slug, taxSlug)),
  })
  if (!tax) return textResult(`Error: Taxonomy "${taxSlug}" not found.`)

  const existing = await ctx.db.query.taxonomyTerms.findFirst({
    where: and(eq(taxonomyTerms.taxonomyId, tax.id), eq(taxonomyTerms.slug, currentSlug)),
  })
  if (!existing) return textResult(`Error: Term "${taxSlug}/${currentSlug}" not found.`)

  const updates: Partial<typeof taxonomyTerms.$inferInsert> = {}
  if (name !== undefined) updates.name = name
  if (description !== undefined) updates.description = description
  if (newSlug !== undefined) {
    const clean = slugify(newSlug)
    if (!clean) return textResult('Error: Invalid newSlug.')
    if (clean !== existing.slug) {
      const dup = await ctx.db.query.taxonomyTerms.findFirst({
        where: and(eq(taxonomyTerms.taxonomyId, tax.id), eq(taxonomyTerms.slug, clean)),
        columns: { id: true },
      })
      if (dup) return textResult(`Error: A term with slug "${clean}" already exists in "${taxSlug}".`)
      updates.slug = clean
    }
  }
  if (parent !== undefined) {
    if (parent === null || parent === '') {
      updates.parentId = null
    }
    else {
      if (!tax.isHierarchical) return textResult(`Error: Taxonomy "${taxSlug}" is flat and does not support parent terms.`)
      const parentRow = await ctx.db.query.taxonomyTerms.findFirst({
        where: and(eq(taxonomyTerms.taxonomyId, tax.id), eq(taxonomyTerms.slug, parent)),
        columns: { id: true },
      })
      if (!parentRow) return textResult(`Error: Parent term "${parent}" not found in "${taxSlug}".`)
      if (parentRow.id === existing.id) return textResult('Error: A term cannot be its own parent.')
      updates.parentId = parentRow.id
    }
  }
  if (!Object.keys(updates).length) return textResult('Error: Nothing to change — provide name, newSlug, description, or parent.')

  await ctx.db.update(taxonomyTerms).set(updates).where(eq(taxonomyTerms.id, existing.id))
  await writeAuditLog(ctx.event, ctx.apiKeyUserId, {
    action: 'update',
    resource: 'taxonomy_term',
    resourceId: existing.id,
    before: { name: existing.name, slug: existing.slug, description: existing.description, parentId: existing.parentId },
    after: updates,
  })
  const finalSlug = updates.slug ?? existing.slug
  return textResult(JSON.stringify({ id: existing.id, path: `${taxSlug}/${finalSlug}`, name: updates.name ?? existing.name, slug: finalSlug }, null, 2))
}

async function deleteTerm(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const parsed = deleteTermArgsSchema.safeParse(args)
  if (!parsed.success) return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  if (!apiKeyRoleAtLeast(ctx.apiKeyRole, 'editor')) {
    return textResult(`Error: Role "${ctx.apiKeyRole}" is unauthorized to delete taxonomy terms (requires editor+).`)
  }
  const { taxonomy: taxSlug, slug: termSlug } = parsed.data
  const tax = await ctx.db.query.taxonomies.findFirst({
    where: and(eq(taxonomies.siteId, ctx.siteId), eq(taxonomies.slug, taxSlug)),
  })
  if (!tax) return textResult(`Error: Taxonomy "${taxSlug}" not found.`)

  const existing = await ctx.db.query.taxonomyTerms.findFirst({
    where: and(eq(taxonomyTerms.taxonomyId, tax.id), eq(taxonomyTerms.slug, termSlug)),
  })
  if (!existing) return textResult(`Error: Term "${taxSlug}/${termSlug}" not found.`)

  await ctx.db.batch([
    ctx.db.update(taxonomyTerms).set({ parentId: null }).where(eq(taxonomyTerms.parentId, existing.id)),
    ctx.db.delete(taxonomyTerms).where(eq(taxonomyTerms.id, existing.id)),
  ])
  await writeAuditLog(ctx.event, ctx.apiKeyUserId, {
    action: 'delete',
    resource: 'taxonomy_term',
    resourceId: existing.id,
    before: { taxonomy: taxSlug, name: existing.name, slug: existing.slug },
  })
  return textResult(`Success: Term "${taxSlug}/${termSlug}" deleted.`)
}

async function listRevisions(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const parsed = listRevisionsArgsSchema.safeParse(args)
  if (!parsed.success) return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)
  const item = await getContentItem(ctx.db, ctx.siteId, parsed.data.id)
  if (!item) return textResult(`Error: Content item "${parsed.data.id}" not found.`)

  const rows = await ctx.db
    .select({
      id: contentRevisions.id,
      title: contentRevisions.title,
      summary: contentRevisions.summary,
      kind: contentRevisions.kind,
      createdAt: contentRevisions.createdAt,
      authorName: users.name,
    })
    .from(contentRevisions)
    .leftJoin(users, eq(contentRevisions.authorId, users.id))
    .where(eq(contentRevisions.itemId, item.id))
    .orderBy(desc(contentRevisions.createdAt), desc(contentRevisions.id))
    .limit(parsed.data.limit ?? 20)

  return textResult(JSON.stringify(rows, null, 2))
}

async function createTranslation(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  if (!apiKeyRoleAtLeast(ctx.apiKeyRole, 'author')) {
    return textResult(`Error: Role "${ctx.apiKeyRole}" is unauthorized to create translations.`)
  }
  const parsed = createTranslationArgsSchema.safeParse(args)
  if (!parsed.success) return textResult(`Error: ${parsed.error.issues.map(i => i.message).join('; ')}`)

  const source = await getContentItem(ctx.db, ctx.siteId, parsed.data.sourceId)
  if (!source) return textResult(`Error: Source item "${parsed.data.sourceId}" not found.`)
  const type = await ctx.db.query.contentTypes.findFirst({
    where: and(eq(contentTypes.id, source.typeId), eq(contentTypes.siteId, ctx.siteId)),
    columns: { slug: true },
  })
  if (!type) return textResult('Error: Source item content type not found.')

  return createContent({
    title: parsed.data.title,
    slug: parsed.data.slug,
    type: type.slug,
    locale: parsed.data.locale,
    sourceItemId: source.sourceItemId ?? source.id,
    content: parsed.data.content !== undefined ? parsed.data.content : source.content,
    excerpt: parsed.data.excerpt !== undefined ? parsed.data.excerpt : source.excerpt,
    seoTitle: parsed.data.seoTitle !== undefined ? parsed.data.seoTitle : source.seoTitle,
    seoDescription: parsed.data.seoDescription !== undefined ? parsed.data.seoDescription : source.seoDescription,
    status: parsed.data.status ?? 'draft',
  }, ctx, { baseContent: source.content })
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

  // Read by buildAuditLogInsert(): every audit row this call writes is marked AI-assisted.
  ctx.event.context.mcpTool = name
  try {
    return withErrorFlag(await runTool(name, args, ctx))
  } catch (err) {
    // A shared helper's HTTP refusal (a plan limit, storage_required, a 404) is a tool
    // result the assistant can act on, not a protocol failure. (Any other throw still
    // becomes a JSON-RPC internal error in mcp.ts, with the same message.)
    if (httpErrorStatus(err) !== undefined) return withErrorFlag(textResult(`Error: ${errorMessage(err)}`))
    throw err
  } finally {
    ctx.event.context.mcpTool = undefined
  }
}

async function runTool(name: string, args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  switch (name) {
    case 'list_content': return listContent(args, ctx)
    case 'list_content_types': return listContentTypes(args, ctx)
    case 'get_content': return getContent(args, ctx)
    case 'create_content': return createContent(args, ctx)
    case 'update_content': return updateContent(args, ctx)
    case 'delete_content': return deleteContent(args, ctx)
    case 'list_revisions': return listRevisions(args, ctx)
    case 'create_translation': return createTranslation(args, ctx)
    case 'search_content': return searchContent(args, ctx)
    case 'list_taxonomies': return listTaxonomies(args, ctx)
    case 'list_membership_tiers': return listMembershipTiers(args, ctx)
    case 'create_preview_link': return createPreviewLink(args, ctx)
    case 'set_team_note': return setTeamNote(args, ctx)
    case 'list_canvas_blocks': return listCanvasBlocks(args)
    case 'get_canvas_page': return getCanvasPage(args, ctx)
    case 'edit_canvas_page': return editCanvasPage(args, ctx)
    case 'list_teachers_and_rooms': return toolJsonResult({ teachersAndRooms: (await listEventResources(ctx.db, ctx.siteId)).map(({ id, kind, name, capacity, isActive }) => ({ id, kind, name, capacity, hidden: !isActive })) })
    case 'create_term': return createTerm(args, ctx)
    case 'update_term': return updateTerm(args, ctx)
    case 'delete_term': return deleteTerm(args, ctx)
    case 'set_content_terms': return setContentTerms(args, ctx)
    case 'get_site_settings': return getSiteSettings(args, ctx)
    case 'update_site_settings': return updateSiteSettings(args, ctx)
    default: return (await callSiteTool(name, args, ctx)) ?? (await callBusinessTool(name, args, ctx)) ?? (await callAssistantTool(name, args, ctx)) ?? (await callStructureTool(name, args, ctx)) ?? textResult(`Error: Unknown tool "${name}"`)
  }
}

/** MCP's `isError` flag, so clients can tell a refusal from a result. */
function withErrorFlag(result: McpToolResult): McpToolResult {
  return result.content[0]?.text.startsWith('Error') ? { ...result, isError: true } : result
}

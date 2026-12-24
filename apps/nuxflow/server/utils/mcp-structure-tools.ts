import { z } from 'zod'
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm'
import { ulid } from 'ulid'
import { canvasTemplates, contentItems, forms, media, type FormField } from '@nuxflow/db/schema'
import { buildAuditLogInsert, batchWithAudit, writeAuditLog } from './audit'
import type { AiAssist } from './ai-provenance'
import { addOwnBlock, getEditorAvailability, removeOwnBlock } from './availability'
import { restoreContentRevision } from './revision-restore'
import { makeContentHomepage } from './homepage-switch'
import { createSiteForm, updateSiteForm } from './form-save'
import { formFieldsSchema, formSlugSchema } from './form-defs'
import { requirePlanFeature } from './hosting-plans'
import { saveMediaFolder, siteMediaFolders } from './media-folder-save'
import { createContentType, updateContentType, CONTENT_TYPE_SLUG_RE } from './content-type-admin'
import { siteChecklistResponse } from './setup-checklist'
import { listAuditLogEntries } from './audit-log-list'
import { isDemoMode } from './demo-mode'
import { CUSTOM_FIELD_TYPES, MAX_CUSTOM_FIELDS } from '../../shared/lib/custom-fields'
import { apiKeyRoleAtLeast, parseToolArgs, textResult, toolJsonResult, toolRoleError, type McpToolContext, type McpToolDefinition, type McpToolResult } from './mcp-common'

// MCP tools for the site's structure and upkeep (plan 25, E3, E4, E6–E10): holiday-let
// blocked nights, restoring a revision, forms, media folders, content types, the setup
// checklist and audit log, the homepage and saved blocks. Each calls the same util as its
// admin screen, with the same role floor. As in mcp-tools.ts, each Zod schema sits next to
// the JSON Schema advertised for it: **change both together**.

function mcpAssist(summary: string | undefined): AiAssist {
  return { kind: 'mcp', instruction: '', summary: summary ?? '' }
}

const CHANGE_SUMMARY = { type: 'string', description: 'One line on what you changed and why, for the audit log' }
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD')

// ── Holiday-let availability (E3) ─────────────────────────────────────────────

const itemArgs = z.object({ item: z.string().min(1).max(40) })
const blockDatesArgs = itemArgs.extend({ start: date, end: date, note: z.string().max(200).optional() })
const unblockArgs = itemArgs.extend({ id: z.string().min(1).max(40) })

async function getAvailability(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const denied = toolRoleError(ctx, 'editor', 'read a holiday let\'s availability')
  if (denied) return denied
  const p = parseToolArgs(itemArgs, args)
  if ('error' in p) return p.error
  const data = await getEditorAvailability(ctx.event, ctx.siteId, p.data.item)
  return toolJsonResult({
    itemId: data.itemId,
    // Booking sites' export links are private keys to someone's calendar: never sent out.
    followedCalendars: data.feeds.map(f => ({ id: f.id, label: f.label, lastSyncedAt: f.lastSyncedAt, lastError: f.lastError, bookedRanges: f.eventCount })),
    blockedByHand: data.blocks.map(b => ({ id: b.id, firstNight: b.startDate, leaveDate: b.endDate, note: b.note })),
    note: 'Nights from followed calendars (Airbnb, Booking.com…) come back at every sync and can\'t be changed here. Dates are nights: firstNight is the first night blocked, leaveDate the day guests leave (not blocked).',
  })
}

async function blockDates(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const denied = toolRoleError(ctx, 'editor', 'block dates')
  if (denied) return denied
  const p = parseToolArgs(blockDatesArgs, args)
  if ('error' in p) return p.error
  const { id } = await addOwnBlock(ctx.event, ctx.siteId, p.data.item, { start: p.data.start, end: p.data.end, note: p.data.note })
  await writeAuditLog(ctx.event, ctx.apiKeyUserId, { action: 'create', resource: 'availability_blocks', resourceId: id, after: { item: p.data.item, start: p.data.start, end: p.data.end, via: 'mcp' } })
  return toolJsonResult({ blocked: true, id, firstNight: p.data.start, leaveDate: p.data.end })
}

async function unblockDates(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const denied = toolRoleError(ctx, 'editor', 'unblock dates')
  if (denied) return denied
  const p = parseToolArgs(unblockArgs, args)
  if ('error' in p) return p.error
  await removeOwnBlock(ctx.event, ctx.siteId, p.data.item, p.data.id)
  await writeAuditLog(ctx.event, ctx.apiKeyUserId, { action: 'delete', resource: 'availability_blocks', resourceId: p.data.id, after: { item: p.data.item, via: 'mcp' } })
  return textResult(`Success: Those nights are free again (if they were blocked by hand on this page).`)
}

// ── Revisions (E4) ────────────────────────────────────────────────────────────

const restoreArgs = z.object({
  id: z.string().min(1).max(40),
  revisionId: z.string().min(1).max(40),
  scope: z.enum(['full', 'content']).default('full'),
  changeSummary: z.string().max(500).optional(),
})

async function restoreRevision(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const denied = toolRoleError(ctx, 'editor', 'restore a revision')
  if (denied) return denied
  const p = parseToolArgs(restoreArgs, args)
  if ('error' in p) return p.error
  const result = await restoreContentRevision(ctx.event, ctx.db, {
    siteId: ctx.siteId,
    itemId: p.data.id,
    revisionId: p.data.revisionId,
    userId: ctx.apiKeyUserId,
    scope: p.data.scope,
    aiAssist: mcpAssist(p.data.changeSummary),
  })
  if (result.toWorkingCopy) {
    return textResult(`Success: The earlier version is in the page's working copy. The live page hasn't changed: the person checks it in the editor and clicks Update. Use create_preview_link to show it.`)
  }
  if (result.unchanged) return textResult('Success: The page already matches that revision. Nothing changed.')
  return textResult(`Success: Restored (${p.data.scope === 'full' ? 'title, body, SEO, settings, fields and tags' : 'title and body'}). Version: ${result.version}. The version before is kept as a revision, so this can be undone.`)
}

// ── Forms (E6) ────────────────────────────────────────────────────────────────

const getFormArgs = z.object({ form: z.string().max(200).optional() })
const fieldInput = z.object({
  id: z.string().max(100).optional(),
  type: z.string(),
  label: z.string(),
  name: z.string(),
}).passthrough()
const saveFormArgs = z.object({
  form: z.string().max(200).optional(),
  name: z.string().trim().min(1).max(200).optional(),
  slug: formSlugSchema.optional(),
  fields: z.array(fieldInput).max(200).optional(),
  status: z.enum(['active', 'draft', 'closed']).optional(),
  redirectUrl: z.string().max(2048).nullable().optional(),
  successMessage: z.string().max(2000).nullable().optional(),
  changeSummary: z.string().max(500).optional(),
})

async function findForm(ctx: McpToolContext, ref: string) {
  return ctx.db.query.forms.findFirst({
    where: and(eq(forms.siteId, ctx.siteId), sql`(${forms.id} = ${ref} OR ${forms.slug} = ${ref})`),
  })
}

async function getForm(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const denied = toolRoleError(ctx, 'editor', 'read forms')
  if (denied) return denied
  const p = parseToolArgs(getFormArgs, args)
  if ('error' in p) return p.error
  if (!p.data.form) {
    const rows = await ctx.db.query.forms.findMany({
      where: eq(forms.siteId, ctx.siteId),
      orderBy: [asc(forms.name)],
      columns: { id: true, name: true, slug: true, status: true, fields: true },
    })
    return toolJsonResult(rows.map(f => ({ id: f.id, name: f.name, slug: f.slug, status: f.status, questions: f.fields.filter(x => x.type !== 'step').length })))
  }
  const form = await findForm(ctx, p.data.form)
  if (!form) return textResult(`Error: Form "${p.data.form}" not found. Call get_form without "form" to list them.`)
  return toolJsonResult({
    id: form.id,
    name: form.name,
    slug: form.slug,
    status: form.status,
    fields: form.fields,
    redirectUrl: form.redirectUrl,
    successMessage: form.successMessage,
    emailsTheTeam: Boolean((form.notifications as { enabled?: boolean } | null)?.enabled),
  })
}

/** Field ids are the builder's; an agent may leave them out (kept by field name). */
function withFieldIds(fields: z.infer<typeof fieldInput>[], existing: FormField[]): unknown[] {
  const byName = new Map(existing.map(f => [f.name, f.id]))
  const used = new Set<string>()
  return fields.map((f) => {
    let id = f.id || byName.get(f.name) || ulid()
    if (used.has(id)) id = ulid()
    used.add(id)
    return { ...f, id }
  })
}

async function saveForm(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const denied = toolRoleError(ctx, 'editor', 'change forms')
  if (denied) return denied
  await requirePlanFeature(ctx.event, 'forms')
  const p = parseToolArgs(saveFormArgs, args)
  if ('error' in p) return p.error
  const input = p.data
  // A site path only: an agent sending visitors to another website is how phishing starts.
  if (input.redirectUrl && (!input.redirectUrl.startsWith('/') || input.redirectUrl.startsWith('//'))) {
    return textResult('Error: redirectUrl must be a path on this site, like /thanks. A person can set an outside address in Admin → Forms.')
  }

  const existing = input.form ? await findForm(ctx, input.form) : null
  if (input.form && !existing) return textResult(`Error: Form "${input.form}" not found.`)
  let fields: FormField[] | undefined
  if (input.fields) {
    const checked = formFieldsSchema.safeParse(withFieldIds(input.fields, existing?.fields ?? []))
    if (!checked.success) return textResult(`Error: ${checked.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; ')}`)
    fields = checked.data
  }
  const assist = mcpAssist(input.changeSummary)
  const redirect = input.redirectUrl === undefined ? {} : { redirectUrl: input.redirectUrl || null }
  const message = input.successMessage === undefined ? {} : { successMessage: input.successMessage }

  if (!existing) {
    if (!input.name || !input.slug) return textResult('Error: A new form needs a name and a slug (its address, e.g. "booking-request").')
    // Saved as a draft unless asked otherwise: a person switches it on in Admin → Forms.
    const { id } = await createSiteForm(ctx.event, ctx.db, ctx.siteId, ctx.apiKeyUserId, {
      name: input.name, slug: input.slug, fields: fields ?? [], status: input.status ?? 'draft', ...redirect, ...message,
    }, assist)
    return toolJsonResult({ created: true, id, status: input.status ?? 'draft', note: 'Nobody is emailed about submissions until a person sets that up in Admin → Forms. Add it to a page with the Form block (formId).' })
  }

  const changes = {
    ...(input.name ? { name: input.name } : {}),
    ...(input.slug ? { slug: input.slug } : {}),
    ...(fields ? { fields } : {}),
    ...(input.status ? { status: input.status } : {}),
    ...redirect,
    ...message,
  }
  if (!Object.keys(changes).length) return textResult('Error: Nothing to change was sent.')
  await updateSiteForm(ctx.event, ctx.db, ctx.siteId, ctx.apiKeyUserId, existing.id, changes, assist)
  return toolJsonResult({ saved: true, id: existing.id, changed: Object.keys(changes), live: (changes.status ?? existing.status) === 'active' })
}

// ── Media folders (E7) ────────────────────────────────────────────────────────

const saveFolderArgs = z.object({
  id: z.string().max(64).optional(),
  name: z.string().trim().min(1).max(100).optional(),
  parentId: z.string().max(64).nullable().optional(),
})
const moveMediaArgs = z.object({
  ids: z.array(z.string().min(1).max(64)).min(1).max(100),
  folderId: z.string().max(64).nullable(),
})

async function listMediaFolders(ctx: McpToolContext): Promise<McpToolResult> {
  const folders = await siteMediaFolders(ctx.db, ctx.siteId)
  const counts = await ctx.db.select({ folderId: media.folderId, n: sql<number>`count(*)` })
    .from(media).where(eq(media.siteId, ctx.siteId)).groupBy(media.folderId)
  const byFolder = new Map(counts.map(c => [c.folderId ?? '', Number(c.n)]))
  return toolJsonResult({
    folders: folders.map(f => ({ id: f.id, name: f.name, parentId: f.parentId, files: byFolder.get(f.id) ?? 0 })),
    filesOutsideFolders: byFolder.get('') ?? 0,
  })
}

async function saveFolder(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const denied = toolRoleError(ctx, 'editor', 'organise media folders')
  if (denied) return denied
  const p = parseToolArgs(saveFolderArgs, args)
  if ('error' in p) return p.error
  const saved = await saveMediaFolder(ctx.event, ctx.db, ctx.siteId, ctx.apiKeyUserId, p.data)
  return toolJsonResult(saved)
}

async function moveMedia(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const denied = toolRoleError(ctx, 'author', 'move media')
  if (denied) return denied
  const p = parseToolArgs(moveMediaArgs, args)
  if ('error' in p) return p.error
  const { folderId } = p.data
  const ids = [...new Set(p.data.ids)]
  if (folderId && !(await siteMediaFolders(ctx.db, ctx.siteId)).some(f => f.id === folderId)) {
    return textResult(`Error: Folder "${folderId}" not found. list_media_folders shows them.`)
  }
  const files = await ctx.db.select({ id: media.id, uploadedBy: media.uploadedBy, folderId: media.folderId })
    .from(media).where(and(eq(media.siteId, ctx.siteId), inArray(media.id, ids)))
  // An author organises their own uploads; other people's files are an editor's (as the media PATCH).
  const mayMove = files.filter(f => apiKeyRoleAtLeast(ctx.apiKeyRole, 'editor') || f.uploadedBy === ctx.apiKeyUserId)
  const movable = mayMove.filter(f => f.folderId !== folderId).map(f => f.id)
  if (movable.length) {
    await batchWithAudit(ctx.db, [
      ctx.db.update(media).set({ folderId }).where(and(eq(media.siteId, ctx.siteId), inArray(media.id, movable))),
    ], buildAuditLogInsert(ctx.event, ctx.apiKeyUserId, { action: 'update', resource: 'media', after: { moved: movable, folderId, via: 'mcp' } }))
  }
  const found = new Set(files.map(f => f.id))
  return toolJsonResult({
    moved: movable.length,
    alreadyThere: mayMove.length - movable.length,
    notYours: files.length - mayMove.length,
    notFound: ids.filter(id => !found.has(id)),
  })
}

// ── Content types (E8) ────────────────────────────────────────────────────────

const saveTypeArgs = z.object({
  id: z.string().max(40).optional(),
  name: z.string().trim().min(1).max(60).optional(),
  singularName: z.string().trim().min(1).max(60).optional(),
  slug: z.string().trim().regex(CONTENT_TYPE_SLUG_RE, 'Use lower-case letters, numbers and hyphens, e.g. property').optional(),
  hasComments: z.boolean().optional(),
  fields: z.array(z.unknown()).max(MAX_CUSTOM_FIELDS).optional(),
  startEditor: z.enum(['canvas', 'text']).optional(),
  changeSummary: z.string().max(500).optional(),
})

async function saveContentType(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const denied = toolRoleError(ctx, 'admin', 'change content types')
  if (denied) return denied
  await requirePlanFeature(ctx.event, 'developer')
  const p = parseToolArgs(saveTypeArgs, args)
  if ('error' in p) return p.error
  const { id, slug, changeSummary, ...changes } = p.data
  const assist = mcpAssist(changeSummary)
  if (!id) {
    if (!changes.name || !changes.singularName || !slug) return textResult('Error: A new content type needs name (e.g. "Properties"), singularName ("Property") and slug ("property").')
    const created = await createContentType(ctx.event, ctx.db, ctx.siteId, ctx.apiKeyUserId, { name: changes.name, singularName: changes.singularName, slug }, assist)
    const { name: _n, singularName: _s, ...rest } = changes
    const changed = Object.keys(rest).length ? await updateContentType(ctx.event, ctx.db, ctx.siteId, ctx.apiKeyUserId, created.id, rest, assist) : []
    return toolJsonResult({ created: true, id: created.id, slug, set: changed })
  }
  if (slug) return textResult('Error: A content type\'s slug can\'t be changed (it\'s in its pages\' addresses).')
  const changed = await updateContentType(ctx.event, ctx.db, ctx.siteId, ctx.apiKeyUserId, id, changes, assist)
  return toolJsonResult({ saved: true, id, changed })
}

// ── Site health (E9) ──────────────────────────────────────────────────────────

const auditArgs = z.object({
  resource: z.string().regex(/^[a-z_]{1,40}$/).optional(),
  days: z.number().int().min(1).max(365).optional(),
  limit: z.number().int().min(1).max(100).optional(),
  offset: z.number().int().min(0).max(100_000).optional(),
})

async function getSiteChecklist(ctx: McpToolContext): Promise<McpToolResult> {
  const denied = toolRoleError(ctx, 'admin', 'read the setup checklist')
  if (denied) return denied
  if (isDemoMode(ctx.event)) return textResult('The setup checklist is switched off in the demo.')
  const res = await siteChecklistResponse(ctx.event, ctx.apiKeyUserId)
  return toolJsonResult({
    summary: res.summary,
    items: res.items?.map(i => ({ id: i.id, title: i.title, tier: i.tier, status: i.status, skipped: i.skipped, detail: i.detail, adminPath: i.fixUrl })),
  })
}

async function getAuditLog(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const denied = toolRoleError(ctx, 'admin', 'read the audit log')
  if (denied) return denied
  const p = parseToolArgs(auditArgs, args)
  if ('error' in p) return p.error
  const limit = p.data.limit ?? 50
  // Stored as SQLite's datetime('now') text, which sorts like this.
  const since = p.data.days ? new Date(Date.now() - p.data.days * 86_400_000).toISOString().replace('T', ' ').slice(0, 19) : undefined
  const entries = await listAuditLogEntries(ctx.db, ctx.siteId, { resource: p.data.resource, since, limit, offset: p.data.offset ?? 0 })
  return toolJsonResult({ entries, more: entries.length === limit })
}

// ── Homepage and saved blocks (E10) ───────────────────────────────────────────

const homepageArgs = z.object({ id: z.string().min(1).max(40), changeSummary: z.string().max(500).optional() })
const savedBlocksArgs = z.object({ kind: z.enum(['section', 'global', 'page_template']).optional(), id: z.string().max(40).optional() })

async function setHomepage(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const denied = toolRoleError(ctx, 'editor', 'change the homepage')
  if (denied) return denied
  const p = parseToolArgs(homepageArgs, args)
  if ('error' in p) return p.error
  const item = await ctx.db.query.contentItems.findFirst({
    where: and(eq(contentItems.id, p.data.id), eq(contentItems.siteId, ctx.siteId)),
    columns: { status: true, slug: true },
  })
  if (!item) return textResult(`Error: Content item "${p.data.id}" not found.`)
  // Agents never publish: this only swaps which live page is the homepage.
  if (item.status !== 'published') {
    return textResult('Error: Only a page that is already live can become the homepage this way. A person publishes it in the editor first (or uses "Publish as homepage").')
  }
  const result = await makeContentHomepage(ctx.event, ctx.db, { siteId: ctx.siteId, itemId: p.data.id, userId: ctx.apiKeyUserId, aiAssist: mcpAssist(p.data.changeSummary) })
  return toolJsonResult({
    homepage: result.id,
    previousHome: result.previousHome ? { ...result.previousHome, now: 'a draft' } : null,
    ...(item.slug === 'home' ? {} : { note: `Its old address /${item.slug} now redirects to /.` }),
  })
}

async function listSavedBlocks(args: unknown, ctx: McpToolContext): Promise<McpToolResult> {
  const denied = toolRoleError(ctx, 'author', 'list saved blocks')
  if (denied) return denied
  const p = parseToolArgs(savedBlocksArgs, args)
  if ('error' in p) return p.error
  if (p.data.id) {
    const [row] = await ctx.db.select().from(canvasTemplates)
      .where(and(eq(canvasTemplates.id, p.data.id), eq(canvasTemplates.siteId, ctx.siteId))).limit(1)
    if (!row) return textResult(`Error: Saved block "${p.data.id}" not found.`)
    return toolJsonResult({ id: row.id, name: row.name, kind: row.kind, description: row.description, blocks: row.blocks })
  }
  const rows = await ctx.db.select({ id: canvasTemplates.id, name: canvasTemplates.name, kind: canvasTemplates.kind, description: canvasTemplates.description, blocks: canvasTemplates.blocks })
    .from(canvasTemplates)
    .where(and(eq(canvasTemplates.siteId, ctx.siteId), p.data.kind ? eq(canvasTemplates.kind, p.data.kind) : undefined))
    .orderBy(desc(canvasTemplates.updatedAt), desc(canvasTemplates.id))
    .limit(200)
  return toolJsonResult(rows.map(r => ({
    id: r.id,
    name: r.name,
    kind: r.kind,
    description: r.description,
    blockTypes: (Array.isArray(r.blocks) ? r.blocks : []).map(b => (b as { type?: unknown }).type).filter(t => typeof t === 'string'),
  })))
}

// ── Definitions ───────────────────────────────────────────────────────────────

const FIELD_TYPE_LIST = CUSTOM_FIELD_TYPES.map(t => t.value)

export const MCP_STRUCTURE_TOOLS: Record<string, McpToolDefinition> = {
  get_availability: {
    description: 'A holiday let\'s availability (editor): the nights blocked by hand on its page, and the booking-site calendars it follows (with when they last synced). `item` is the page with the Availability calendar block.',
    scope: 'read:content',
    inputSchema: { type: 'object', properties: { item: { type: 'string', description: 'The content item id' } }, required: ['item'] },
  },
  block_dates: {
    description: 'Block nights on a holiday let\'s calendar (editor), e.g. the owner staying or repairs. Dates are nights: start = the first night, end = the day guests would leave (not blocked). Shows on the site at once and goes out in the page\'s calendar export to booking sites.',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: {
        item: { type: 'string', description: 'The content item id' },
        start: { type: 'string', description: 'First night, YYYY-MM-DD' },
        end: { type: 'string', description: 'The day after the last night, YYYY-MM-DD' },
        note: { type: 'string', description: 'Shown to the team only' },
      },
      required: ['item', 'start', 'end'],
    },
  },
  unblock_dates: {
    description: 'Free nights that were blocked by hand (editor). Nights from a followed booking-site calendar can\'t be freed here.',
    scope: 'write:content',
    inputSchema: { type: 'object', properties: { item: { type: 'string' }, id: { type: 'string', description: 'The id from get_availability\'s blockedByHand' } }, required: ['item', 'id'] },
  },
  restore_revision: {
    description: 'Bring back an earlier version of a page from list_revisions (editor). On a live page it goes into the working copy for a person to check and Update; on a draft it\'s restored straight away, keeping the current version as a revision. scope "full" (default) also restores SEO, settings, custom fields and tags; "content" only title and body.',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The content item id' },
        revisionId: { type: 'string' },
        scope: { type: 'string', enum: ['full', 'content'] },
        changeSummary: CHANGE_SUMMARY,
      },
      required: ['id', 'revisionId'],
    },
  },
  get_form: {
    description: 'A form\'s questions and settings (editor), without anyone\'s answers. Leave out `form` to list the site\'s forms.',
    scope: 'read:content',
    inputSchema: { type: 'object', properties: { form: { type: 'string', description: 'The form\'s slug or id' } } },
  },
  save_form: {
    description: 'Make a form, or change one (editor). Without `form`: a new form (name and slug needed), saved as a draft unless you send status. With `form`: send only what changes; `fields` replaces the whole list (read it with get_form first). Field types: text, email, textarea, select, radio, checkbox, number, date, file, computed, hidden, signature, step (a page break), consent. Each field: {type, label, name (letters, numbers, - and _; unique), required?, placeholder?, options?: [{label, value}], showIf?: {field, op: equals|not_equals|contains|filled|empty, value?}}. Changes to an active form are live at once. Who gets emailed about submissions is set by a person in Admin → Forms, never here.',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: {
        form: { type: 'string', description: 'The form to change (slug or id); leave out for a new one' },
        name: { type: 'string' },
        slug: { type: 'string', description: 'Its address: lower-case letters, numbers and hyphens' },
        fields: { type: 'array', items: { type: 'object' }, description: 'The whole list of questions, in order' },
        status: { type: 'string', enum: ['active', 'draft', 'closed'], description: 'active = taking answers' },
        redirectUrl: { type: ['string', 'null'], description: 'A page on this site to go to after sending, e.g. /thanks' },
        successMessage: { type: ['string', 'null'], description: 'Shown after sending, when there\'s no redirect' },
        changeSummary: CHANGE_SUMMARY,
      },
    },
  },
  list_media_folders: {
    description: 'The media library\'s folders (nested by parentId) with how many files are in each.',
    scope: 'read:content',
    inputSchema: { type: 'object', properties: {} },
  },
  save_media_folder: {
    description: 'Make a media folder, or rename or move one (editor). Without id: a new folder (name needed). parentId puts it inside another folder; null = at the top.',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string' }, name: { type: 'string' }, parentId: { type: ['string', 'null'] } },
    },
  },
  move_media: {
    description: 'Move media files into a folder (folderId null = out of any folder). Up to 100 at once. An author can move their own uploads; other people\'s need an editor.',
    scope: 'write:content',
    inputSchema: {
      type: 'object',
      properties: { ids: { type: 'array', items: { type: 'string' } }, folderId: { type: ['string', 'null'] } },
      required: ['ids', 'folderId'],
    },
  },
  save_content_type: {
    description: `Make a content type or change one (admin), e.g. Properties with price and bedrooms fields. Without id: name, singularName and slug needed. With id: send only what changes; \`fields\` replaces the whole list (list_content_types shows it). Each field: {key (lower-case letters, numbers, _; starts with a letter), label, type (${FIELD_TYPE_LIST.join(', ')}), required?, options? (strings, for select/multiselect), subFields? ([{key, label, type: text|number|url|email}] for repeater), prefix?, suffix?, showOnPage?, filterable?}. Up to ${MAX_CUSTOM_FIELDS} fields. Removing a field keeps values already saved on items. Show the person the change first.`,
    scope: 'manage:settings',
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        name: { type: 'string', description: 'Plural, e.g. Properties' },
        singularName: { type: 'string', description: 'e.g. Property' },
        slug: { type: 'string', description: 'Only for a new type, e.g. property' },
        hasComments: { type: 'boolean' },
        fields: { type: 'array', items: { type: 'object' } },
        startEditor: { type: 'string', enum: ['canvas', 'text'], description: 'Which editor new items open in' },
        changeSummary: CHANGE_SUMMARY,
      },
    },
  },
  get_site_checklist: {
    description: 'The "finish setting up your site" checklist (admin): what\'s done, to do or broken (file storage, email, domain, SEO basics, backups…), with where to fix each in the admin.',
    scope: 'read:content',
    inputSchema: { type: 'object', properties: {} },
  },
  get_audit_log: {
    description: 'Who changed what and when (admin), newest first, with whether AI helped. E.g. days: 7 for "what changed this week?". resource narrows it: content_item, settings, media, menu, form, user, content_type, redirect…',
    scope: 'read:content',
    inputSchema: {
      type: 'object',
      properties: {
        resource: { type: 'string' },
        days: { type: 'number', description: 'Only the last N days' },
        limit: { type: 'number', description: 'Default 50, at most 100' },
        offset: { type: 'number' },
      },
    },
  },
  set_homepage: {
    description: 'Make a live page the homepage (editor). The current homepage becomes a draft at /previous-home (nothing is lost) and the page\'s old address redirects to /. Only for pages already published: a person publishes new pages.',
    scope: 'write:content',
    inputSchema: { type: 'object', properties: { id: { type: 'string', description: 'The content item id' }, changeSummary: CHANGE_SUMMARY }, required: ['id'] },
  },
  list_saved_blocks: {
    description: 'Saved sections, page templates and global blocks (a global block shows the same content on every page that has it). With id: that one\'s blocks, to copy into a Canvas page. To place a global block, add {"type": "canvas-global", "props": {"templateId": "<id>"}} to a Canvas page.',
    scope: 'read:content',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['section', 'global', 'page_template'] },
        id: { type: 'string' },
      },
    },
  },
}

export async function callStructureTool(name: string, args: unknown, ctx: McpToolContext): Promise<McpToolResult | null> {
  switch (name) {
    case 'get_availability': return getAvailability(args, ctx)
    case 'block_dates': return blockDates(args, ctx)
    case 'unblock_dates': return unblockDates(args, ctx)
    case 'restore_revision': return restoreRevision(args, ctx)
    case 'get_form': return getForm(args, ctx)
    case 'save_form': return saveForm(args, ctx)
    case 'list_media_folders': return listMediaFolders(ctx)
    case 'save_media_folder': return saveFolder(args, ctx)
    case 'move_media': return moveMedia(args, ctx)
    case 'save_content_type': return saveContentType(args, ctx)
    case 'get_site_checklist': return getSiteChecklist(ctx)
    case 'get_audit_log': return getAuditLog(args, ctx)
    case 'set_homepage': return setHomepage(args, ctx)
    case 'list_saved_blocks': return listSavedBlocks(args, ctx)
    default: return null
  }
}

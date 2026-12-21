// The content editor's form (pages/admin/content/[id].vue) as plain data: its shape, filling
// it from the item the server sends, and turning it back into the save request. No Vue here,
// so the rules are unit-tested (tests/unit/content-editor-form.test.ts).
import type { CustomFieldValues } from '#shared/lib/custom-fields'
import { parseEpisode, type EpisodeType } from '#shared/lib/podcast'
import { parseFeaturedImage } from '#shared/lib/featured-image'
import { eventDay, floatingDate, utcToZoned, zonedToUtc, type EventRecurrence } from '@nuxflow/canvas/events'
import { ulid } from 'ulid'
import type { ProductForm, ProductFormVariant } from '~/types/admin-forms'

export type EventStatusChoice = 'scheduled' | 'postponed' | 'cancelled'

/** The working copy of a live page (content-drafts.ts): what was typed but not yet Updated. */
export interface WorkingCopyInfo {
  version: number
  updatedAt: string
  authorName: string | null
}

/** `GET /api/v1/content/:id`, as the editor reads it. */
export interface ContentEditorItem {
  title: string; slug: string; status: string; scheduledAt?: string; unpublishAt?: string | null
  content?: unknown; seoTitle?: string; seoDescription?: string
  canonicalUrl?: string | null; focusKeyword?: string | null; metaRobots?: string | null
  excerpt?: string; ogImage?: string
  settings?: Record<string, unknown>
  allowComments?: boolean | null; typeHasComments?: boolean
  typeSlug?: string
  eventStartAt?: string | null; eventEndAt?: string | null; eventLocation?: string | null
  eventUrl?: string | null; eventAllDay?: boolean | null
  eventRsvpEnabled?: boolean | null; eventRsvpCapacity?: number | null; eventRsvpClosesAt?: string | null
  eventRecurrence?: EventRecurrence | null; eventPrice?: number | null; eventCurrency?: string | null
  eventCancelHours?: number | null; eventPassesAllowed?: boolean | null; eventPassCredits?: number | null
  eventTeacherId?: string | null; eventRoomId?: string | null
  eventRsvpCloseHours?: number | null; eventReminderHours?: number | null; eventSecondReminderHours?: number | null; eventStatus?: EventStatusChoice | null
  fields?: CustomFieldValues | null
  canEdit?: boolean
  canRestore?: boolean
  trashedAt?: string | null
  version?: number
  publicPath?: string
  locale?: string | null
  languages?: { id: string; title: string; locale: string | null; status: string; isOriginal: boolean }[]
  sourceItemId?: string | null
  termIds?: string[]
  product?: Omit<ProductForm, 'variants'> & { variants: Omit<ProductFormVariant, 'stockWas'>[] } | null
  shopCurrency?: string | null
  publishedAt?: string | null
  authorId?: string | null
  authors?: { id: string; name: string }[]
  draft?: (WorkingCopyInfo & { data: Record<string, unknown> }) | null
  // The team's internal note (content-internal-note.ts) and whether this person may change it.
  internalNote?: { text: string; byName: string | null; at: string } | null
  canNote?: boolean
}

export interface PodcastForm {
  audioUrl: string
  duration: string
  episode: number | null
  season: number | null
  explicit: boolean
  artwork: string
  episodeType: EpisodeType
}

export interface ContentEditorForm {
  title: string
  slug: string
  status: string
  scheduledAt: string | undefined
  // Take down on (site wall clock, like scheduledAt): archived by the every-minute task.
  unpublishAt: string | undefined
  publishedAt: string | undefined
  authorId: string | undefined
  content: unknown
  seoTitle: string
  seoDescription: string
  canonicalUrl: string
  focusKeyword: string
  metaRobots: string
  socialTitle: string
  socialDescription: string
  socialImage: string
  schemaType: string
  excerpt: string
  ogImage: string
  // The featured image's alt text and focal point (settings.featuredImage, featured-image.ts).
  featuredAlt: string
  featuredFocalX: number | null
  featuredFocalY: number | null
  access: string
  // Password-protected pages: a new password to send once (write-only), and whether the
  // page already has one (the server never returns the password or its hash).
  pagePassword: string
  hasPassword: boolean
  allowComments: boolean | null
  eventStartAt: string
  eventEndAt: string
  eventLocation: string
  eventUrl: string
  eventAllDay: boolean
  eventRsvpEnabled: boolean
  eventRsvpCapacity: number | null
  eventRsvpClosesAt: string
  eventRecurrence: EventRecurrence | null
  eventPrice: number | null
  eventCurrency: string
  eventCancelHours: number | null
  eventPassesAllowed: boolean
  eventPassCredits: number | null
  eventTeacherId: string | null
  eventRoomId: string | null
  eventRsvpCloseHours: number | null
  eventReminderHours: number | null
  eventSecondReminderHours: number | null
  eventStatus: EventStatusChoice
  fields: CustomFieldValues
  intakeFormId: string
  podcast: PodcastForm
  // Taxonomy term ids — saved with the rest of the item (see EditorTermPicker).
  termIds: string[]
  // A product's options and variants (EditorProductSettingsPanel); null for anything else.
  product: ProductForm | null
}

/** A whole-page AI change or the editor's smaller AI help, recorded with the save (ai-provenance.ts). */
export interface AiAssist {
  kind: string
  instruction: string
  summary: string
}

export const EMPTY_DOC = { type: 'doc', content: [{ type: 'paragraph' }] }
export const EMPTY_CANVAS = { type: 'canvas', blocks: [] }

/** True for a body with nothing in it: an empty Canvas page or a doc of empty paragraphs. */
export function isEmptyBody(content: unknown): boolean {
  if (!content || typeof content !== 'object') return true
  const c = content as { type?: string; blocks?: unknown[]; content?: { type?: string; content?: unknown[] }[] }
  if (c.type === 'canvas') return !c.blocks?.length
  return !c.content?.length || c.content.every(n => n.type === 'paragraph' && !n.content?.length)
}

/** A product's starting point: one variant, no options. */
export function newProductForm(): ProductForm {
  return { optionNames: [], images: [], variants: [{ id: ulid(), sku: null, options: [], priceMinor: 0, compareAtMinor: null, stock: null, stockWas: null, weightGrams: null, kind: 'physical', imageUrl: null, isActive: true }] }
}

function emptyPodcast(): PodcastForm {
  return { audioUrl: '', duration: '', episode: null, season: null, explicit: false, artwork: '', episodeType: 'full' }
}

/** An empty form, before the item (or nothing, for a new one) arrives. */
export function createEditorForm(): ContentEditorForm {
  return {
    title: '',
    slug: '',
    status: 'draft',
    scheduledAt: undefined,
    unpublishAt: undefined,
    publishedAt: undefined,
    authorId: undefined,
    content: EMPTY_DOC,
    seoTitle: '',
    seoDescription: '',
    canonicalUrl: '',
    focusKeyword: '',
    metaRobots: '',
    socialTitle: '',
    socialDescription: '',
    socialImage: '',
    schemaType: '',
    excerpt: '',
    ogImage: '',
    featuredAlt: '',
    featuredFocalX: null,
    featuredFocalY: null,
    access: 'public',
    pagePassword: '',
    hasPassword: false,
    allowComments: null,
    eventStartAt: '',
    eventEndAt: '',
    eventLocation: '',
    eventUrl: '',
    eventAllDay: false,
    eventRsvpEnabled: false,
    eventRsvpCapacity: null,
    eventRsvpClosesAt: '',
    eventRecurrence: null,
    eventPrice: null,
    eventCurrency: 'GBP',
    eventCancelHours: null,
    eventPassesAllowed: true,
    eventPassCredits: null,
    eventTeacherId: null,
    eventRoomId: null,
    eventRsvpCloseHours: null,
    eventReminderHours: null,
    eventSecondReminderHours: null,
    eventStatus: 'scheduled',
    fields: {},
    intakeFormId: '',
    podcast: emptyPodcast(),
    termIds: [],
    product: null,
  }
}

// All-day events are plain dates in the form (YYYY-MM-DD), timed ones the site's wall
// clock (YYYY-MM-DDTHH:mm). The two functions below are exact opposites, so opening and
// saving an event never moves it.
export function eventDateForForm(stored: string | null | undefined, allDay: boolean, timeZone: string): string {
  return allDay ? eventDay(stored, true, timeZone) : utcToZoned(stored, timeZone)
}

export function eventDateForSave(value: string, allDay: boolean, timeZone: string): string | null {
  if (!value) return null
  return allDay ? floatingDate(value.slice(0, 10)) : zonedToUtc(value, timeZone)
}

/** The live page with the working copy's fields on top, for filling the form. */
export function withWorkingCopy<T extends { settings?: Record<string, unknown>; draft?: { data: Record<string, unknown> } | null }>(val: T): T {
  const data = val.draft?.data
  if (!data) return val
  const settings = data.settings !== undefined
    ? { ...(data.settings as Record<string, unknown>), hasPassword: val.settings?.hasPassword }
    : val.settings
  return { ...val, ...data, settings }
}

/** Fills the form from a loaded item (already merged with its working copy, see withWorkingCopy). */
export function fillEditorForm(form: ContentEditorForm, val: ContentEditorItem, timeZone: string): void {
  const settings = (val.settings ?? null) as Record<string, unknown> | null
  form.title = val.title ?? ''
  form.slug = val.slug ?? ''
  form.status = val.status ?? 'draft'
  form.scheduledAt = utcToZoned(val.scheduledAt, timeZone) || undefined
  form.publishedAt = utcToZoned(val.publishedAt, timeZone) || undefined
  form.unpublishAt = utcToZoned(val.unpublishAt, timeZone) || undefined
  form.authorId = val.authorId ?? undefined
  form.content = val.content ?? EMPTY_DOC
  form.seoTitle = val.seoTitle ?? ''
  form.seoDescription = val.seoDescription ?? ''
  form.canonicalUrl = val.canonicalUrl ?? ''
  form.focusKeyword = val.focusKeyword ?? ''
  form.metaRobots = val.metaRobots ?? ''
  form.socialTitle = String(settings?.socialTitle ?? '')
  form.socialDescription = String(settings?.socialDescription ?? '')
  form.socialImage = String(settings?.socialImage ?? '')
  form.schemaType = String(settings?.schemaType ?? '')
  form.excerpt = val.excerpt ?? ''
  form.ogImage = val.ogImage ?? ''
  const fi = parseFeaturedImage(val.settings)
  form.featuredAlt = fi.alt
  form.featuredFocalX = fi.focalX
  form.featuredFocalY = fi.focalY
  form.access = settings?.access as string ?? ((val as { visibility?: string }).visibility === 'private' ? 'private' : 'public')
  form.hasPassword = Boolean(settings?.hasPassword)
  form.pagePassword = ''
  form.allowComments = val.allowComments ?? null
  form.eventAllDay = val.eventAllDay ?? false
  form.eventStartAt = eventDateForForm(val.eventStartAt, form.eventAllDay, timeZone)
  form.eventEndAt = eventDateForForm(val.eventEndAt, form.eventAllDay, timeZone)
  form.eventLocation = val.eventLocation ?? ''
  form.eventUrl = val.eventUrl ?? ''
  form.eventRsvpEnabled = val.eventRsvpEnabled ?? false
  form.eventRsvpCapacity = val.eventRsvpCapacity ?? null
  form.eventRsvpClosesAt = utcToZoned(val.eventRsvpClosesAt, timeZone)
  form.eventRecurrence = val.eventRecurrence ?? null
  form.eventPrice = val.eventPrice ?? null
  form.eventCurrency = val.eventCurrency ?? 'GBP'
  form.eventCancelHours = val.eventCancelHours ?? null
  form.eventPassesAllowed = val.eventPassesAllowed ?? true
  form.eventPassCredits = val.eventPassCredits ?? null
  form.eventTeacherId = val.eventTeacherId ?? null
  form.eventRoomId = val.eventRoomId ?? null
  form.eventRsvpCloseHours = val.eventRsvpCloseHours ?? null
  form.eventReminderHours = val.eventReminderHours ?? null
  form.eventSecondReminderHours = val.eventSecondReminderHours ?? null
  form.eventStatus = val.eventStatus ?? 'scheduled'
  form.fields = { ...(val.fields ?? {}) }
  form.intakeFormId = String(settings?.intakeFormId ?? '')
  const ep = parseEpisode(val.settings)
  form.podcast = { audioUrl: ep?.audioUrl ?? '', duration: ep?.duration ?? '', episode: ep?.episode ?? null, season: ep?.season ?? null, explicit: ep?.explicit ?? false, artwork: ep?.artwork ?? '', episodeType: ep?.episodeType ?? 'full' }
  form.termIds = val.termIds ?? []
  form.product = val.product
    // A working copy keeps the stock it started from, so Update adds only the change made.
    ? { ...val.product, variants: val.product.variants.map(v => ({ ...v, stockWas: (v as Partial<ProductFormVariant>).stockWas ?? v.stock })) }
    : val.typeSlug === 'product' && !val.sourceItemId ? newProductForm() : null
}

/** The fields EditorSeoPanel edits (SEO, social sharing and content access). */
export interface SeoPanelFields {
  seoTitle?: string
  seoDescription?: string
  access?: string
  pagePassword?: string
  hasPassword?: boolean
  canonicalUrl?: string
  focusKeyword?: string
  metaRobots?: string
  socialTitle?: string
  socialDescription?: string
  socialImage?: string
  schemaType?: string
}

export function seoPanelFields(form: ContentEditorForm): SeoPanelFields {
  return {
    seoTitle: form.seoTitle,
    seoDescription: form.seoDescription,
    access: form.access,
    pagePassword: form.pagePassword,
    hasPassword: form.hasPassword,
    canonicalUrl: form.canonicalUrl,
    focusKeyword: form.focusKeyword,
    metaRobots: form.metaRobots,
    socialTitle: form.socialTitle,
    socialDescription: form.socialDescription,
    socialImage: form.socialImage,
    schemaType: form.schemaType,
  }
}

/** Writes the panel's changes back (`hasPassword` is the server's to set, never the panel's). */
export function applySeoPanelFields(form: ContentEditorForm, v: SeoPanelFields): void {
  form.seoTitle = v.seoTitle ?? ''
  form.seoDescription = v.seoDescription ?? ''
  form.access = v.access ?? 'public'
  form.pagePassword = v.pagePassword ?? ''
  form.canonicalUrl = v.canonicalUrl ?? ''
  form.focusKeyword = v.focusKeyword ?? ''
  form.metaRobots = v.metaRobots ?? ''
  form.socialTitle = v.socialTitle ?? ''
  form.socialDescription = v.socialDescription ?? ''
  form.socialImage = v.socialImage ?? ''
  form.schemaType = v.schemaType ?? ''
}

/**
 * A new item started from a day on the calendar: /admin/content/new?type=…&date=…&title=…
 * Returns true when it set a publish date, which an editor (not an author) also schedules.
 */
export function prefillFromCalendar(
  form: ContentEditorForm,
  query: Record<string, unknown>,
  opts: { isEvent: boolean; today: string; slugFor: (title: string) => string },
): boolean {
  const day = typeof query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(query.date) ? query.date : ''
  if (typeof query.title === 'string') {
    form.title = query.title
    form.slug = opts.slugFor(form.title)
  }
  if (day && opts.isEvent) {
    form.eventStartAt = `${day}T09:00`
    return false
  }
  // A publish date only makes sense ahead of today. Authors can't schedule, so for them
  // it stays a planned date on a draft until an editor picks it up.
  if (day && day >= opts.today) {
    form.scheduledAt = `${day}T09:00`
    return true
  }
  return false
}

export interface SaveBodyContext {
  timeZone: string
  /** The status to send: the drop-down's, the stored one (autosave) or Publish's. */
  status: string
  /** Site wall clock, like the form's. */
  scheduledAt: string | undefined
  isNew: boolean
  autosave: boolean
  storedPublishedAt: string | null | undefined
  storedAuthorId: string | null | undefined
  /** Only sent when the type has fields, so other types' saves stay exactly as before. */
  includeFields: boolean
  newPassword: string | undefined
  aiAssist: AiAssist | null
  expectedVersion: number | null
  toWorkingCopy: boolean
  workingCopyVersion: number | null
  applyDraft: boolean
}

/** The body for `POST /api/v1/content` and `PATCH /api/v1/content/:id`. */
export function buildContentSaveBody(form: ContentEditorForm, ctx: SaveBodyContext) {
  const tz = ctx.timeZone
  return {
    title: form.title,
    slug: form.slug,
    status: ctx.status,
    scheduledAt: ctx.scheduledAt ? zonedToUtc(ctx.scheduledAt, tz) : null,
    ...(form.publishedAt ? { publishedAt: zonedToUtc(form.publishedAt, tz) } : (ctx.storedPublishedAt ? { publishedAt: null } : {})),
    ...(form.authorId && form.authorId !== ctx.storedAuthorId ? { authorId: form.authorId } : {}),
    // Always sent, like scheduledAt; the server only checks it when the time changes.
    unpublishAt: form.unpublishAt ? zonedToUtc(form.unpublishAt, tz) : null,
    content: form.content,
    seoTitle: form.seoTitle,
    seoDescription: form.seoDescription,
    canonicalUrl: form.canonicalUrl || null,
    focusKeyword: form.focusKeyword || null,
    metaRobots: (form.metaRobots || null) as 'index,follow' | 'noindex,follow' | 'noindex,nofollow' | 'index,nofollow' | null,
    excerpt: form.excerpt || null,
    ogImage: form.ogImage || null,
    // The whole settings object is replaced on save, so everything kept in it is sent.
    settings: {
      access: form.access,
      ...(form.intakeFormId ? { intakeFormId: form.intakeFormId } : {}),
      ...(form.podcast.audioUrl ? { podcast: { ...form.podcast } } : {}),
      ...(form.socialTitle.trim() ? { socialTitle: form.socialTitle.trim() } : {}),
      ...(form.socialDescription.trim() ? { socialDescription: form.socialDescription.trim() } : {}),
      ...(form.socialImage.trim() ? { socialImage: form.socialImage.trim() } : {}),
      ...(form.schemaType.trim() ? { schemaType: form.schemaType.trim() } : {}),
      ...(form.ogImage && (form.featuredAlt.trim() || form.featuredFocalX !== null)
        ? { featuredImage: { alt: form.featuredAlt.trim(), focalX: form.featuredFocalX, focalY: form.featuredFocalY } }
        : {}),
    },
    allowComments: form.allowComments,
    eventStartAt: eventDateForSave(form.eventStartAt, form.eventAllDay, tz),
    eventEndAt: eventDateForSave(form.eventEndAt, form.eventAllDay, tz),
    eventLocation: form.eventLocation || null,
    eventUrl: form.eventUrl || null,
    eventAllDay: form.eventAllDay,
    eventRsvpEnabled: form.eventRsvpEnabled || null,
    eventRsvpCapacity: form.eventRsvpCapacity,
    eventRsvpClosesAt: form.eventRsvpClosesAt ? zonedToUtc(form.eventRsvpClosesAt, tz) : null,
    eventRecurrence: form.eventRecurrence,
    eventPrice: form.eventPrice,
    eventCurrency: form.eventPrice ? form.eventCurrency : null,
    eventCancelHours: form.eventCancelHours,
    // Unset means yes, so a post saved for the first time since this existed isn't a change.
    eventPassesAllowed: form.eventPassesAllowed ? null : false,
    eventPassCredits: form.eventPassCredits,
    eventTeacherId: form.eventTeacherId,
    eventRoomId: form.eventRoomId,
    eventRsvpCloseHours: form.eventRsvpCloseHours || null,
    // 0 means "no reminder", so not `||`.
    eventReminderHours: form.eventReminderHours ?? null,
    eventSecondReminderHours: form.eventSecondReminderHours || null,
    // Stored as null when going ahead, so saving an older event isn't a change.
    eventStatus: form.eventStatus === 'scheduled' ? null : form.eventStatus,
    ...(ctx.includeFields ? { fields: form.fields } : {}),
    termIds: form.termIds,
    pagePassword: ctx.newPassword,
    ...(form.product ? { product: form.product } : {}),
    ...(ctx.aiAssist ? { aiAssist: ctx.aiAssist } : {}),
    ...(!ctx.isNew ? { saveMode: (ctx.autosave ? 'autosave' : 'manual') as 'autosave' | 'manual' } : {}),
    ...(!ctx.isNew && ctx.expectedVersion ? { expectedVersion: ctx.expectedVersion } : {}),
    ...(ctx.toWorkingCopy
      ? { target: 'draft' as const, ...(ctx.workingCopyVersion !== null ? { expectedDraftVersion: ctx.workingCopyVersion } : {}) }
      : {}),
    ...(ctx.applyDraft && !ctx.isNew ? { applyDraft: true } : {}),
  }
}

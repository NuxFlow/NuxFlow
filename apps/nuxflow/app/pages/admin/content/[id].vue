<script setup lang="ts">
import type { ShopStatus } from '#shared/lib/shop-types'
import type { ContentTypesResponse } from '#shared/lib/content-type-types'
import { parseEpisode, type EpisodeType } from '#shared/lib/podcast'
import type { CustomFieldValues } from '#shared/lib/custom-fields'
import { eventDay, floatingDate, todayIn, utcToZoned, zonedToUtc, type EventRecurrence } from '@nuxflow/canvas/events'
import { renderTipTap } from '#shared/lib/render-tiptap'
import { stripHtmlToPlainText } from '#shared/lib/html-text'
import { contentSlugShapeProblem, normalizeContentSlug, slugify } from '#shared/lib/slug'
import { autosaveWouldDropMedia } from '~/utils/editor-media-guard'
import { backupDiffers, clearEditorBackup, editorBackupKey, readEditorBackup, writeEditorBackup, type EditorBackup } from '~/utils/editor-backup'
import { TRASH_DAYS } from '#shared/lib/content-trash'
import { featuredImagePosition, parseFeaturedImage } from '#shared/lib/featured-image'
import { ulid } from 'ulid'
import { getBlockDefinition } from '@nuxflow/canvas'
import { prePublishProblems } from '~/utils/prepublish-check'
import type { ProductForm, ProductFormVariant } from '~/types/admin-forms'
definePageMeta({ layout: 'admin', middleware: ['auth'] })

const route = useRoute()
const id = computed(() => route.params.id as string)
const isNew = computed(() => id.value === 'new')

// Dates are typed and shown in the site's time zone; only UTC instants are stored.
const siteTimeZone = await useSiteTimeZone()
const aiStatus = useAiStatus()
const pageViewsUrl: string = '/api/v1/analytics/pages'
const { data: pageViewsData } = useFetch<{ readable: boolean; viewsByPath: Record<string, number> }>(pageViewsUrl, { server: false, lazy: true })
const itemPageViews = computed<number | null>(() => {
  if (isNew.value || !pageViewsData.value?.readable || !item.value) return null
  const p = item.value.publicPath ?? `/${item.value.slug}`
  return pageViewsData.value.viewsByPath[p] ?? 0
})

// server: false — the content API requires auth; the SSR $fetch never carries the
// browser session cookie, so requireUserSession(event) throws and Nuxt marks the
// key as "handled" (with null data), silently preventing any client-side re-fetch.
// Skipping the server fetch entirely lets the client always fetch with its cookie.
const { data: item, error: loadError, refresh } = await useAsyncData(
  `content-${id.value}`,
  () => isNew.value ? Promise.resolve(null) : $fetch<{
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
    eventRsvpCloseHours?: number | null; eventReminderHours?: number | null; eventSecondReminderHours?: number | null; eventStatus?: 'scheduled' | 'postponed' | 'cancelled' | null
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
    // The working copy of a live page (content-drafts.ts): what was typed but not yet Updated.
    draft?: { data: Record<string, unknown>; version: number; updatedAt: string; authorName: string | null } | null
    // The team's internal note (content-internal-note.ts) and whether this person may change it.
    internalNote?: { text: string; byName: string | null; at: string } | null
    canNote?: boolean
  }>(`/api/v1/content/${id.value}`),
  { server: false },
)
// Anyone else with this item open right now (a notice, not a lock). Only for a saved,
// editable item: there's nothing to clash over otherwise.
const { others: othersEditing } = useEditingPresence(computed(() => (!isNew.value && item.value && item.value.canEdit !== false) ? id.value : null))
const othersEditingText = computed(() => {
  const names = othersEditing.value.map(p => p.name || 'Someone')
  if (!names.length) return ''
  return names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
})

// The team's note, kept apart from `item` (a shallow ref) so saving it shows straight away.
const teamNote = ref<{ text: string; byName: string | null; at: string } | null>(null)
watch(item, (v) => { teamNote.value = v?.internalNote ?? null }, { immediate: true })

const EMPTY_DOC = { type: 'doc', content: [{ type: 'paragraph' }] }
const EMPTY_CANVAS = { type: 'canvas', blocks: [] }

// form starts empty; populated by the watch below once async data arrives.
// We cannot rely on item.value being set at setup time: when the SSR payload
// is absent (auth middleware can't verify the session server-side on Cloudflare
// Workers, so the page falls back to CSR), item.value is undefined here even
// after the await, because Nuxt resolves the composable before the fetch finishes.
const form = reactive({
  title: '',
  slug: '',
  status: 'draft' as string,
  scheduledAt: undefined as string | undefined,
  // Take down on (site wall clock, like scheduledAt): archived by the every-minute task.
  unpublishAt: undefined as string | undefined,
  publishedAt: undefined as string | undefined,
  authorId: undefined as string | undefined,
  content: EMPTY_DOC as unknown,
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
  // The featured image's alt text and focal point (settings.featuredImage, featured-image.ts).
  featuredAlt: '',
  featuredFocalX: null as number | null,
  featuredFocalY: null as number | null,
  access: 'public' as string,
  // Password-protected pages: a new password to send once (write-only), and whether the
  // page already has one (the server never returns the password or its hash).
  pagePassword: '',
  hasPassword: false,
  allowComments: null as boolean | null,
  eventStartAt: '',
  eventEndAt: '',
  eventLocation: '',
  eventUrl: '',
  eventAllDay: false,
  eventRsvpEnabled: false,
  eventRsvpCapacity: null as number | null,
  eventRsvpClosesAt: '',
  eventRecurrence: null as EventRecurrence | null,
  eventPrice: null as number | null,
  eventCurrency: 'GBP',
  eventCancelHours: null as number | null,
  eventPassesAllowed: true,
  eventPassCredits: null as number | null,
  eventTeacherId: null as string | null,
  eventRoomId: null as string | null,
  eventRsvpCloseHours: null as number | null,
  eventReminderHours: null as number | null,
  eventSecondReminderHours: null as number | null,
  eventStatus: 'scheduled' as 'scheduled' | 'postponed' | 'cancelled',
  fields: {} as CustomFieldValues,
  intakeFormId: '',
  podcast: { audioUrl: '', duration: '', episode: null as number | null, season: null as number | null, explicit: false, artwork: '', episodeType: 'full' as EpisodeType },
  // Taxonomy term ids — saved with the rest of the item (see EditorTermPicker).
  termIds: [] as string[],
  // A product's options and variants (EditorProductSettingsPanel); null for anything else.
  product: null as ProductForm | null,
})

/** A product's starting point: one variant, no options. */
function newProductForm(): ProductForm {
  return { optionNames: [], images: [], variants: [{ id: ulid(), sku: null, options: [], priceMinor: 0, compareAtMinor: null, stock: null, stockWas: null, weightGrams: null, kind: 'physical', imageUrl: null, isActive: true }] }
}

// Product prices are in the shop's currency. A new product reads it from Admin → Shop.
const shopCurrency = ref('GBP')

// A saved item that hasn't arrived yet (fetched in the browser only, see above).
const loadingItem = computed(() => !isNew.value && !item.value && !loadError.value)
const activeTypeSlug = computed(() => {
  if (isNew.value) return (route.query.type as string) || 'page'
  return item.value?.typeSlug ?? 'page'
})

// The content type's own fields (Admin → Content types), shown in the Details panel.
const { data: contentTypesData } = useFetch<ContentTypesResponse>('/api/v1/content-types', { server: false })
const activeType = computed(() => contentTypesData.value?.types.find(t => t.slug === activeTypeSlug.value))
const fieldDefs = computed(() => activeType.value?.fields ?? [])
// "Post", "Event", a site's own "Property": for the title box and the details card.
const typeSingular = computed(() => {
  const name = activeType.value?.singularName || activeTypeSlug.value
  return name.charAt(0).toUpperCase() + name.slice(1)
})

// Podcast episodes (Settings → Podcast): items of the podcast's content type get an audio panel.
const { data: publicSite } = usePublicSite({ server: false })
const isEpisodeType = computed(() => Boolean(publicSite.value?.podcast) && publicSite.value?.podcast?.contentType === activeTypeSlug.value)

const addressReady = ref(false)
onMounted(() => { addressReady.value = true })
// The page's full web address under the Slug box (audit F3). A translation lives at
// /{language}/{original's slug}, whatever its own slug, so the server's path is used for it.
const fullAddress = computed(() => {
  const slug = normalizeContentSlug(form.slug) || form.slug
  if (!slug && !item.value?.sourceItemId) return ''
  const path = item.value?.sourceItemId
    ? (item.value.publicPath ?? '')
    : (slug === 'home' ? '/' : `/${slug}`)
  if (!path) return ''
  // Only after mount: the site's details load in the browser, so the server has neither.
  if (!addressReady.value) return ''
  const base = (publicSite.value?.canonicalBase || window.location.origin).replace(/\/$/, '')
  return `${base}${path}`
})
// Renaming a live page's address: the old one sends visitors on (redirectMovedPaths).
const addressWillRedirect = computed(() => savedStatus.value === 'published' && Boolean(item.value?.slug) && !item.value?.sourceItemId
  && (normalizeContentSlug(form.slug) || form.slug) !== item.value?.slug)
const toast = useToast()
async function copyAddress() {
  try {
    await navigator.clipboard.writeText(fullAddress.value)
    toast.add({ title: 'Address copied', color: 'success' })
  }
  catch {
    toast.add({ title: "Couldn't copy the address", color: 'error' })
  }
}

// Client proofing: a saved page with a gallery that lets clients pick favourites shows their picks.
const hasAppointmentBlock = computed(() => !isNew.value && JSON.stringify(form.content ?? '').includes('canvas-appointment'))
const hasAvailabilityBlock = computed(() => !isNew.value && JSON.stringify(form.content ?? '').includes('canvas-availability'))
const hasProofingGallery = computed(() => !isNew.value && JSON.stringify(form.content ?? '').includes('"allowFavourites":true'))

// Tell the sidebar, once mounted: it has already rendered by the time this page's data arrives
// on the server, so setting it earlier would make the server and browser HTML disagree.
const editingType = useEditingContentType()
// Nothing until the item has loaded: its type isn't known yet, and "All content" lit for a
// moment before Posts was the wrong link (QA GAP-004).
const knownTypeSlug = computed(() => (loadingItem.value ? null : activeTypeSlug.value))
onMounted(() => { editingType.value = knownTypeSlug.value })
watch(knownTypeSlug, (slug) => { if (import.meta.client) editingType.value = slug })
onBeforeUnmount(() => { editingType.value = null })

// All-day events are plain dates in the form (YYYY-MM-DD), timed ones the site's wall
// clock (YYYY-MM-DDTHH:mm). The two functions below are exact opposites, so opening and
// saving an event never moves it.
function eventDateForForm(stored: string | null | undefined, allDay: boolean): string {
  return allDay ? eventDay(stored, true, siteTimeZone.value) : utcToZoned(stored, siteTimeZone.value)
}

function eventDateForSave(value: string, allDay: boolean): string | null {
  if (!value) return null
  return allDay ? floatingDate(value.slice(0, 10)) : zonedToUtc(value, siteTimeZone.value)
}

// A new product starts with one variant, in the shop's currency.
if (isNew.value && activeTypeSlug.value === 'product') {
  form.product = newProductForm()
  if (import.meta.client) {
    $fetch<ShopStatus>('/api/v1/shop').then((r) => { shopCurrency.value = r.settings.currency }).catch(() => null)
  }
}

// A new item started from a day on the calendar: /admin/content/new?type=…&date=…&title=…
if (isNew.value) {
  const day = typeof route.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(route.query.date) ? route.query.date : ''
  if (typeof route.query.title === 'string') {
    form.title = route.query.title
    form.slug = slugFromTitle(form.title)
  }
  if (day && activeTypeSlug.value === 'event') {
    form.eventStartAt = `${day}T09:00`
  }
  else if (day && day >= todayIn(siteTimeZone.value)) {
    // A publish date only makes sense ahead of today. Authors can't schedule, so for them
    // it stays a planned date on a draft until an editor picks it up.
    form.scheduledAt = `${day}T09:00`
    if (roleAtLeast((await fetchAdminAccess())?.role, 'editor')) form.status = 'scheduled'
  }
}

// Populate (once) when the async data resolves — works for both SSR hydration
// and CSR fetches. A flag prevents overwriting edits the user has already made.
let formSeeded = false
// The version this tab last saw — sent with every save so a change made elsewhere (another
// tab, another person, a scheduled publish, a revision restore) is refused, not overwritten.
const itemVersion = ref<number | null>(null)
const versionConflict = ref(false)
// The status (and publish-on date) as stored. Autosave always sends these, so changing the
// Status drop-down only takes effect when someone presses Save or Publish — it used to be
// autosaved 10 s later, publishing or archiving a page nobody had confirmed.
const savedStatus = ref<string | null>(null)
const savedScheduledAt = ref<string | undefined>(undefined)
// A live page's working copy (MYSTUFF/plan/21): on a published page every save goes here,
// and only Update puts it on the site. Null when there's nothing waiting.
const workingCopy = ref<{ version: number; updatedAt: string; authorName: string | null } | null>(null)
const isLive = computed(() => !isNew.value && savedStatus.value === 'published')
// The live page with the working copy's fields on top, for filling the form.
function withWorkingCopy<T extends { settings?: Record<string, unknown>; draft?: { data: Record<string, unknown> } | null }>(val: T): T {
  const data = val.draft?.data
  if (!data) return val
  const settings = data.settings !== undefined
    ? { ...(data.settings as Record<string, unknown>), hasPassword: val.settings?.hasPassword }
    : val.settings
  return { ...val, ...data, settings }
}
watch(item, (loaded) => {
  if (!loaded || formSeeded) return
  formSeeded = true
  const val = withWorkingCopy(loaded)
  workingCopy.value = loaded.draft
    ? { version: loaded.draft.version, updatedAt: loaded.draft.updatedAt, authorName: loaded.draft.authorName }
    : null
  itemVersion.value = loaded.version ?? null
  savedStatus.value = loaded.status ?? 'draft'
  versionConflict.value = false
  form.title = val.title ?? ''
  form.slug = val.slug ?? ''
  form.status = val.status ?? 'draft'
  form.scheduledAt = utcToZoned(val.scheduledAt, siteTimeZone.value) || undefined
  savedScheduledAt.value = form.scheduledAt
  form.publishedAt = utcToZoned(val.publishedAt, siteTimeZone.value) || undefined
  form.unpublishAt = utcToZoned(val.unpublishAt, siteTimeZone.value) || undefined
  form.authorId = val.authorId ?? undefined
  form.content = val.content ?? EMPTY_DOC
  form.seoTitle = val.seoTitle ?? ''
  form.seoDescription = val.seoDescription ?? ''
  form.canonicalUrl = val.canonicalUrl ?? ''
  form.focusKeyword = val.focusKeyword ?? ''
  form.metaRobots = val.metaRobots ?? ''
  form.socialTitle = String((val.settings as Record<string, unknown> | null)?.socialTitle ?? '')
  form.socialDescription = String((val.settings as Record<string, unknown> | null)?.socialDescription ?? '')
  form.socialImage = String((val.settings as Record<string, unknown> | null)?.socialImage ?? '')
  form.schemaType = String((val.settings as Record<string, unknown> | null)?.schemaType ?? '')
  form.excerpt = val.excerpt ?? ''
  form.ogImage = val.ogImage ?? ''
  {
    const fi = parseFeaturedImage(val.settings)
    form.featuredAlt = fi.alt
    form.featuredFocalX = fi.focalX
    form.featuredFocalY = fi.focalY
  }
  form.access = (val.settings as Record<string, unknown> | null)?.access as string ?? ((val as { visibility?: string }).visibility === 'private' ? 'private' : 'public')
  form.hasPassword = Boolean((val.settings as Record<string, unknown> | null)?.hasPassword)
  form.pagePassword = ''
  form.allowComments = val.allowComments ?? null
  form.eventAllDay = val.eventAllDay ?? false
  form.eventStartAt = eventDateForForm(val.eventStartAt, form.eventAllDay)
  form.eventEndAt = eventDateForForm(val.eventEndAt, form.eventAllDay)
  form.eventLocation = val.eventLocation ?? ''
  form.eventUrl = val.eventUrl ?? ''
  form.eventRsvpEnabled = val.eventRsvpEnabled ?? false
  form.eventRsvpCapacity = val.eventRsvpCapacity ?? null
  form.eventRsvpClosesAt = utcToZoned(val.eventRsvpClosesAt, siteTimeZone.value)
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
  form.intakeFormId = String((val.settings as Record<string, unknown> | null)?.intakeFormId ?? '')
  {
    const ep = parseEpisode(val.settings)
    form.podcast = { audioUrl: ep?.audioUrl ?? '', duration: ep?.duration ?? '', episode: ep?.episode ?? null, season: ep?.season ?? null, explicit: ep?.explicit ?? false, artwork: ep?.artwork ?? '', episodeType: ep?.episodeType ?? 'full' }
  }
  form.termIds = val.termIds ?? []
  form.product = val.product
    // A working copy keeps the stock it started from, so Update adds only the change made.
    ? { ...val.product, variants: val.product.variants.map(v => ({ ...v, stockWas: (v as Partial<ProductFormVariant>).stockWas ?? v.stock })) }
    : val.typeSlug === 'product' && !val.sourceItemId ? newProductForm() : null
  if (val.shopCurrency) shopCurrency.value = val.shopCurrency
  // Filling the form from the server isn't an edit: no unsaved-changes warning, no autosave.
  nextTick(() => {
    dirty.value = false
    clearTimeout(autoSaveTimer)
    rememberClean()
  })
}, { immediate: true })

// ── Editor mode (TipTap vs Canvas) ───────────────────────────────────────────

const contentIsCanvas = computed(() =>
  (form.content as Record<string, unknown> | null)?.type === 'canvas',
)

// We must never mount TipTap when content is canvas — TipTap would corrupt the
// canvas JSON by emitting an empty doc when it fails to parse the canvas format.
const editorMode = computed<'tiptap' | 'canvas'>(() =>
  contentIsCanvas.value ? 'canvas' : 'tiptap',
)

// Per-session backups so toggling between modes doesn't destroy content
const modeBackup: { tiptap?: unknown; canvas?: unknown } = {}

/** True for a body with nothing in it: an empty Canvas page or a doc of empty paragraphs. */
function isEmptyBody(content: unknown): boolean {
  if (!content || typeof content !== 'object') return true
  const c = content as { type?: string; blocks?: unknown[]; content?: { type?: string; content?: unknown[] }[] }
  if (c.type === 'canvas') return !c.blocks?.length
  return !c.content?.length || c.content.every(n => n.type === 'paragraph' && !n.content?.length)
}

// Switching editors starts the other kind of body empty (the two formats don't convert), so
// ask first when there's something to lose. The empty body is never autosaved over the
// stored one either (see the autosave watch); only an explicit Save writes it.
async function confirmModeSwitch(target: string): Promise<boolean> {
  if (isEmptyBody(form.content)) return true
  return await useConfirm().confirm({
    title: `Switch to the ${target} editor?`,
    description: "It starts with an empty page: what you have now isn't converted. You can switch back to it until you leave this page, and the empty page isn't saved unless you press Save.",
    confirmLabel: 'Switch',
    color: 'warning',
  })
}

async function switchToCanvas() {
  if (editorMode.value === 'canvas' || !canEdit.value) return
  if (!modeBackup.canvas && !await confirmModeSwitch('Canvas')) return
  clearTimeout(autoSaveTimer)
  modeBackup.tiptap = form.content
  form.content = modeBackup.canvas ?? { ...EMPTY_CANVAS }
}

async function switchToTipTap() {
  if (editorMode.value === 'tiptap' || !canEdit.value) return
  if (!modeBackup.tiptap && !await confirmModeSwitch('text')) return
  clearTimeout(autoSaveTimer)
  modeBackup.canvas = form.content
  form.content = modeBackup.tiptap ?? { ...EMPTY_DOC }
}

// A new item opens in its type's editor (Admin → Content types → New items start in; pages
// default to Canvas). Types load in the browser, so this runs once they arrive, and only
// while the body is still empty and nobody has picked an editor by hand.
if (isNew.value && import.meta.client) {
  let applied = false
  watch(activeType, (type) => {
    if (!type || applied) return
    applied = true
    if (type.startEditor === 'canvas' && editorMode.value === 'tiptap' && isEmptyBody(form.content) && !modeBackup.canvas && !modeBackup.tiptap) {
      form.content = { ...EMPTY_CANVAS }
    }
  }, { immediate: true })
}

// Readability check (SeoPanel) needs rendered HTML — only meaningful for a TipTap prose
// body; a Canvas page has no single HTML body to score, so this stays undefined for it and
// SeoPanel hides the readability card entirely (see its `v-if="bodyHtml"`).
const bodyHtml = computed(() => editorMode.value === 'tiptap' ? renderTipTap(form.content) : undefined)
// Plain text for AI term suggestions — the excerpt, else the prose body with tags stripped.
const bodyText = computed(() => form.excerpt || stripHtmlToPlainText(bodyHtml.value ?? ''))

useHead({ title: computed(() => form.title || `${isNew.value ? 'New' : 'Edit'} ${inSentence(typeSingular.value)}`) })

// Auto-generate slug from title on new items
function slugFromTitle(title: string): string {
  return slugify(title)
}

// Shown under the slug field while it isn't a valid address (the server refuses it too).
const slugProblem = computed(() => (form.slug ? contentSlugShapeProblem(form.slug) : null))
// A new item's address follows its title until someone types an address of their own
// (emptying the field hands it back to the title).
const slugTypedByHand = ref(false)
function onSlugInput(value: string) {
  slugTypedByHand.value = Boolean(value)
}
watch(() => form.title, (title) => {
  if (isNew.value && !slugTypedByHand.value) form.slug = slugFromTitle(title)
})

const saving = ref(false)
const lastSaved = ref<Date | null>(null)
const saveError = ref('')
const showRevisions = ref(false)
const showTranslateModal = ref(false)
const showImagePicker = ref(false)

// Picking a featured image brings its alt text and focal point from the media library.
function pickFeaturedImage(f: { url: string, altText?: string, focalX?: number | null, focalY?: number | null }) {
  form.ogImage = f.url
  form.featuredAlt = f.altText ?? ''
  const both = typeof f.focalX === 'number' && typeof f.focalY === 'number'
  form.featuredFocalX = both ? f.focalX! : null
  form.featuredFocalY = both ? f.focalY! : null
  showImagePicker.value = false
}
const featuredPosition = computed(() => featuredImagePosition({ alt: '', focalX: form.featuredFocalX, focalY: form.featuredFocalY }) ?? '50% 50%')
function setFeaturedFocus(ev: MouseEvent) {
  if (!canEdit.value) return
  const box = (ev.currentTarget as HTMLElement).getBoundingClientRect()
  form.featuredFocalX = Math.round(Math.min(100, Math.max(0, ((ev.clientX - box.left) / box.width) * 100)))
  form.featuredFocalY = Math.round(Math.min(100, Math.max(0, ((ev.clientY - box.top) / box.height) * 100)))
}

const router = useRouter()
// The form is filled from the item once (formSeeded); after a restore it has to be filled
// again, or the editor keeps showing the old text and the next autosave writes it back
// over the restored version.
async function onRevisionRestored() {
  formSeeded = false
  lastSavedContent.value = null
  await refresh()
}

function onTranslated(newId: string) {
  showTranslateModal.value = false
  router.push(`/admin/content/${newId}`)
}

// False when the server says this user can't change this item (an author opening someone
// else's item, or their own item after it was published, or a viewer) — autosave is paused
// and a notice is shown rather than letting every save fail.
const siteRole = useSiteRole()
const canEdit = computed(() => (isNew.value ? siteRole.can('author') : item.value?.canEdit !== false))

// In the Trash (content-trash.ts): read-only until restored, which brings it back as a draft.
const isTrashed = computed(() => item.value?.status === 'trashed')
const trashedUntil = computed(() => {
  const at = item.value?.trashedAt
  return at ? formatLocalDate(new Date(new Date(at).getTime() + TRASH_DAYS * 86_400_000).toISOString()) : null
})
async function restoreFromTrash() {
  const contentUrl: string = `/api/v1/content/${id.value}`
  await runAction(async () => {
    const res = await $fetch<{ slug: string, slugChanged: boolean }>(contentUrl, { method: 'PATCH', body: { restore: true } })
    await refresh()
    return res
  }, {
    key: 'restore',
    successTitle: res => res.slugChanged ? `Restored as a draft at /${res.slug}` : 'Restored as a draft',
    errorTitle: "Couldn't restore it",
  })
}

// AI suggestions: while one is on the canvas waiting for Keep/Discard nothing is saved —
// autosave used to publish a generated draft on a live page before anyone had looked at
// it. A kept suggestion is recorded with the next save (audit log: "AI-assisted"), so
// the history shows the change was suggested by AI and approved by this person.
const aiReviewing = ref(false)
// "Open in the editor" from the admin AI helper: ?ai=<instruction> opens "Change this page"
// with it filled in. Read once and dropped from the URL, so a reload doesn't ask again.
const aiInstruction = typeof route.query.ai === 'string' ? route.query.ai.slice(0, 2000) : null
if (aiInstruction && import.meta.client) {
  onMounted(() => {
    const query = { ...route.query }
    delete query.ai
    router.replace({ query })
  })
}
const pendingAiAssist = ref<{ kind: 'generate' | 'edit'; instruction: string; summary: string } | null>(null)
// Smaller AI help applied in the editor (a reworded field, grammar fixes, SEO text) — sent
// as aiAssist with the next save when there's no whole-page AI change waiting.
const editorAiChanges = useEditorAiChanges()
editorAiChanges.value = []
function aiAssistForSave() {
  if (pendingAiAssist.value) return pendingAiAssist.value
  const changes = editorAiChanges.value
  if (!changes.length) return null
  return {
    kind: [...new Set(changes.map(c => c.kind))].join(',').slice(0, 40),
    instruction: '',
    summary: changes.map(c => c.summary).join('; ').slice(0, 2000),
  }
}
function onAiReview(active: boolean) {
  aiReviewing.value = active
  if (active) return
  saveError.value = ''
  // Discard puts the page back as it was; if nothing else changed, there's nothing unsaved
  // (it used to leave "Unsaved changes" and a leave-page prompt, QA GAP-017).
  nextTick(() => {
    if (dirty.value && cleanFormJson !== null && JSON.stringify(form) === cleanFormJson) {
      dirty.value = false
      clearTimeout(autoSaveTimer)
    }
  })
}
function onAiKept(info: { kind: 'generate' | 'edit'; instruction: string; summary: string }) {
  pendingAiAssist.value = info
  if (!isNew.value) save()
}

let autoSaveTimer: ReturnType<typeof setTimeout>
// The body as last saved (or loaded), for the autosave media check below.
const lastSavedContent = ref<unknown>(null)
const mediaRemovedUnsaved = ref(false)
watch(item, (loaded) => {
  if (loaded && lastSavedContent.value === null) lastSavedContent.value = loaded.content
}, { immediate: true })
// Unsaved edits: warns before leaving the page (a new item is never autosaved, and autosave
// waits 10 s), and cleared by every successful save.
const dirty = ref(false)
// Counts edits, so a save only marks the form clean if nothing was typed while it ran.
let editCount = 0
// Set while a save writes its result back into the form (new status, stock baseline,
// password flag) — those aren't edits, and used to count as unsaved changes after Publish.
let applyingSaveResult = false
// A status picked in the drop-down but not yet saved (see savedStatus).
const statusPending = computed(() => !isNew.value && savedStatus.value !== null && form.status !== savedStatus.value)
watch(form, () => {
  if (!canEdit.value || applyingSaveResult) return
  if (isNew.value) {
    if (form.title || !isEmptyBody(form.content)) dirty.value = true
    return // don't auto-save before first explicit save
  }
  if (!formSeeded) return  // don't auto-save while initial data is still loading
  editCount++
  dirty.value = true
  if (aiReviewing.value) return
  if (versionConflict.value) return
  // Never autosave an empty body over stored content (an editor switch, or a slip): only an
  // explicit Save can do that.
  if (isEmptyBody(form.content) && !isEmptyBody(item.value?.content)) return
  // Nor one with fewer pictures/videos than the last save (QA BUG-006): Save still can.
  mediaRemovedUnsaved.value = autosaveWouldDropMedia(form.content, lastSavedContent.value)
  if (mediaRemovedUnsaved.value) {
    clearTimeout(autoSaveTimer)
    return
  }
  clearTimeout(autoSaveTimer)
  autoSaveTimer = setTimeout(() => save(undefined, { autosave: true }), 10_000)
})

useUnsavedChangesGuard(() => dirty.value)

// The form as it was when it last had no unsaved changes (loaded or saved).
let cleanFormJson: string | null = null
function rememberClean() {
  nextTick(() => {
    if (!dirty.value) cleanFormJson = JSON.stringify(form)
  })
}
watch(dirty, (now) => {
  if (!now) rememberClean()
})

// ── Unsaved work kept in this browser (editor-backup.ts, audit F2) ───────────
// Written a second after each edit while there are unsaved changes, cleared by a save.
const backupKey = computed(() => import.meta.client ? editorBackupKey(window.location.host, id.value, activeTypeSlug.value) : '')
// A copy found on opening, offered back until restored or thrown away.
const offeredBackup = ref<EditorBackup | null>(null)
let backupTimer: ReturnType<typeof setTimeout> | undefined
function writeBackupNow() {
  clearTimeout(backupTimer)
  if (!backupKey.value || !dirty.value || !canEdit.value) return
  writeEditorBackup(localStorage, backupKey.value, form as unknown as Record<string, unknown>, isNew.value ? null : itemVersion.value)
}
function forgetBackup() {
  clearTimeout(backupTimer)
  if (backupKey.value) clearEditorBackup(localStorage, backupKey.value)
}
watch(form, () => {
  if (!dirty.value || offeredBackup.value) return // never overwrite a copy not yet looked at
  clearTimeout(backupTimer)
  backupTimer = setTimeout(writeBackupNow, 1000)
})
// The copy is shown once the item has loaded, and only if it holds something the page doesn't.
const showBackupOffer = computed(() => Boolean(offeredBackup.value) && (isNew.value || Boolean(item.value))
  && backupDiffers(offeredBackup.value!, form as unknown as Record<string, unknown>))
const backupSavedSince = computed(() => Boolean(offeredBackup.value?.baseVersion) && itemVersion.value !== null
  && offeredBackup.value!.baseVersion !== itemVersion.value)
function restoreBackup() {
  const copy = offeredBackup.value
  if (!copy) return
  offeredBackup.value = null
  Object.assign(form, copy.form)
}
function throwAwayBackup() {
  offeredBackup.value = null
  forgetBackup()
}
// Leaving or hiding the tab writes at once (the second's wait could lose the last words).
function onPageHide() { writeBackupNow() }
onMounted(() => {
  offeredBackup.value = readEditorBackup(localStorage, backupKey.value)
  window.addEventListener('pagehide', onPageHide)
})
onBeforeUnmount(() => {
  writeBackupNow()
  window.removeEventListener('pagehide', onPageHide)
})
// Ctrl/Cmd+S saves (keys pressed inside the Canvas frame arrive as the editor's `save` event).
function onSaveShortcut(e: KeyboardEvent) {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
    e.preventDefault()
    if (canEdit.value && !saving.value) save()
  }
}
onMounted(() => {
  window.addEventListener('keydown', onSaveShortcut)
})

// Ref onto the (dynamically-resolved) Canvas editor so we can flush any
// in-flight debounced field edit before reading `form.content` below — the
// editor coalesces rapid prop edits for ~120ms (see useCanvas.ts) so a save
// triggered mid-keystroke doesn't otherwise ship stale content.
const canvasEditorRef = ref<{ flushPendingProps?: () => void } | null>(null)

// One save at a time. Two at once (an autosave firing while Save or Publish was running)
// both sent the same expectedVersion, so the second was refused as "changed somewhere
// else" and autosave stopped. A save asked for while one runs waits for it, then goes.
let saveInFlight: Promise<void> | null = null
async function save(overrideStatus?: string, opts?: SaveOptions) {
  clearTimeout(autoSaveTimer)
  while (saveInFlight) await saveInFlight.catch(() => {})
  const run = saveNow(overrideStatus, opts)
  saveInFlight = run
  try {
    await run
  } finally {
    if (saveInFlight === run) saveInFlight = null
  }
}

// Not useAdminAction(): autosave reports its state inline next to the back button
// (saving / saved at / the error), not as a toast every 10 seconds.
interface SaveOptions {
  autosave?: boolean
  // Update: put a live page's working copy on the site (no effect on other pages).
  apply?: boolean
}
// Set when Update was refused because the live page changed since the working copy began.
const liveChangedVersion = ref<number | null>(null)

async function saveNow(overrideStatus?: string, opts?: SaveOptions) {
  // An item that didn't load leaves the form empty; never save that over it.
  if (!isNew.value && !item.value) return
  // A save queued behind another one that hit a version conflict must not try again.
  if (versionConflict.value && !isNew.value) return
  if (editorMode.value === 'canvas') {
    canvasEditorRef.value?.flushPendingProps?.()
    await nextTick()
  }
  if (aiReviewing.value) {
    saveError.value = 'Keep or discard the AI suggestion first.'
    return
  }
  if (!form.title.trim()) {
    saveError.value = 'Add a title before saving.'
    return
  }
  // Autosave keeps the stored status, and a scheduled item's stored publish-on date:
  // when something goes live (or comes down) is only decided by pressing Save or Publish.
  const keepStoredStatus = Boolean(opts?.autosave && !isNew.value && savedStatus.value)
  const statusToSend = overrideStatus ?? (keepStoredStatus ? savedStatus.value! : form.status)
  const scheduledAtToSend = keepStoredStatus && savedStatus.value === 'scheduled' ? savedScheduledAt.value : form.scheduledAt
  // On a live page that stays live, everything but Update goes to the working copy.
  const toWorkingCopy = isLive.value && statusToSend === 'published' && !opts?.apply
  // A new page password is only sent when it takes effect (never kept in a working copy).
  if (!toWorkingCopy && form.access === 'password' && !form.hasPassword && !form.pagePassword) {
    saveError.value = 'Enter a password for this page (under Content access) before saving.'
    return
  }
  if (activeTypeSlug.value === 'product' && form.product?.variants.some(v => v.priceMinor < 0)) {
    saveError.value = 'Product price must be 0 or greater.'
    return
  }
  const newPassword = !toWorkingCopy && form.access === 'password' && form.pagePassword ? form.pagePassword : undefined
  saving.value = true
  saveError.value = ''
  const editsAtStart = editCount
  const wasNew = isNew.value
  try {
    const aiAssistToSend = aiAssistForSave()
    const sentAiChanges = editorAiChanges.value.length
    const body = {
      title: form.title,
      slug: form.slug,
      status: statusToSend,
      scheduledAt: scheduledAtToSend ? zonedToUtc(scheduledAtToSend, siteTimeZone.value) : null,
      ...(form.publishedAt ? { publishedAt: zonedToUtc(form.publishedAt, siteTimeZone.value) } : (item.value?.publishedAt ? { publishedAt: null } : {})),
      ...(form.authorId && form.authorId !== item.value?.authorId ? { authorId: form.authorId } : {}),
      // Always sent, like scheduledAt; the server only checks it when the time changes.
      unpublishAt: form.unpublishAt ? zonedToUtc(form.unpublishAt, siteTimeZone.value) : null,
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
      eventStartAt: eventDateForSave(form.eventStartAt, form.eventAllDay),
      eventEndAt: eventDateForSave(form.eventEndAt, form.eventAllDay),
      eventLocation: form.eventLocation || null,
      eventUrl: form.eventUrl || null,
      eventAllDay: form.eventAllDay,
      eventRsvpEnabled: form.eventRsvpEnabled || null,
      eventRsvpCapacity: form.eventRsvpCapacity,
      eventRsvpClosesAt: form.eventRsvpClosesAt ? zonedToUtc(form.eventRsvpClosesAt, siteTimeZone.value) : null,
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
      // Only sent when the type has fields, so other types' saves stay exactly as before.
      ...(fieldDefs.value.length ? { fields: form.fields } : {}),
      termIds: form.termIds,
      pagePassword: newPassword,
      ...(form.product ? { product: form.product } : {}),
      ...(aiAssistToSend ? { aiAssist: aiAssistToSend } : {}),
      ...(!isNew.value ? { saveMode: (opts?.autosave ? 'autosave' : 'manual') as 'autosave' | 'manual' } : {}),
      ...(!isNew.value && itemVersion.value ? { expectedVersion: itemVersion.value } : {}),
      ...(toWorkingCopy
        ? { target: 'draft' as const, ...(workingCopy.value ? { expectedDraftVersion: workingCopy.value.version } : {}) }
        : {}),
      ...(opts?.apply && !isNew.value ? { applyDraft: true } : {}),
    }
    const sentAiAssist = pendingAiAssist.value
    if (isNew.value) {
      const result = await $fetch<{ id: string }>('/api/v1/content', {
        method: 'POST',
        body: { ...body, typeSlug: (route.query.type as string) || 'page' },
      })
      dirty.value = false
      forgetBackup()
      if (!sentAiAssist) editorAiChanges.value.splice(0, sentAiChanges)
      await navigateTo(`/admin/content/${result.id}`, { replace: true })
    } else {
      // Explicit `string` widening works around a Nitro $fetch type-inference
      // bug specific to this route: /api/v1/content/:id also has sibling
      // routes nested under a content/[id]/ folder (comments, terms,
      // revisions), which confuses AvailableRouterMethod's template-literal
      // route matching for a bare template-literal URL and collapses the
      // allowed `method` type to "GET" only. Passing a plain-`string`-typed
      // variable instead of the inline template literal sidesteps that
      // matching path entirely. Confirmed independent of any Nuxt auth
      // module — reproduces identically with none installed.
      const contentUrl: string = `/api/v1/content/${id.value}`
      const result = await $fetch<{ id: string; version: number; draft?: { version: number; updatedAt: string } | null }>(contentUrl, { method: 'PATCH', body })
      itemVersion.value = result.version
      lastSaved.value = new Date()
      lastSavedContent.value = body.content
      mediaRemovedUnsaved.value = false
      liveChangedVersion.value = null
      workingCopy.value = result.draft
        ? { version: result.draft.version, updatedAt: result.draft.updatedAt, authorName: null }
        : null
      savedStatus.value = body.status
      savedScheduledAt.value = scheduledAtToSend
      if (sentAiAssist) {
        if (pendingAiAssist.value === sentAiAssist) pendingAiAssist.value = null
      } else {
        editorAiChanges.value.splice(0, sentAiChanges)
      }
      applyingSaveResult = true
      // Stock just saved is the new starting point for the next change (sent as a difference).
      // A working copy isn't saved stock: its difference is applied at Update.
      if (form.product && !toWorkingCopy) for (const v of form.product.variants) v.stockWas = v.stock
      if (overrideStatus) form.status = overrideStatus
      // Just went live with no date set: show when, without a reload (QA GAP-004).
      if (body.status === 'published' && !form.publishedAt && !toWorkingCopy) {
        form.publishedAt = utcToZoned(new Date().toISOString(), siteTimeZone.value) || undefined
      }
    }
    if (newPassword) {
      applyingSaveResult = true
      form.hasPassword = true
      // Cleared only if nobody typed a different one while the save was in flight.
      if (form.pagePassword === newPassword) form.pagePassword = ''
    }
    if (!wasNew) {
      // Clean only if nothing was typed while the save ran and no status change is waiting
      // (otherwise leaving the page now would lose it without a warning).
      dirty.value = editCount !== editsAtStart || statusPending.value
      if (!dirty.value) forgetBackup()
    }
  } catch (e: unknown) {
    const conflictData = (e as { data?: { data?: { code?: string; currentVersion?: number } } }).data?.data
    if (getErrorStatus(e) === 409 && opts?.apply && conflictData?.code !== 'draft_conflict' && conflictData?.currentVersion) {
      // Update refused: the live page changed since this working copy began. The working copy
      // is kept; publish() asks whether to replace the live page with it.
      liveChangedVersion.value = conflictData.currentVersion
    }
    else if (getErrorStatus(e) === 409 && conflictData?.code === 'draft_conflict') {
      versionConflict.value = true
      clearTimeout(autoSaveTimer)
      saveError.value = 'These changes were saved somewhere else since you opened the page (another tab, or another person). Copy anything you need, then reload to see them.'
    }
    else if (getErrorStatus(e) === 409 && !isNew.value) {
      // Someone (or something) saved a newer version. Stop autosaving rather than keep failing.
      versionConflict.value = true
      clearTimeout(autoSaveTimer)
      saveError.value = 'This page was changed somewhere else (another tab, another person, or a scheduled publish). Copy anything you need, then reload to see the latest version.'
    }
    else saveError.value = getErrorMessage(e, 'Failed to save. Please try again.')
  } finally {
    saving.value = false
    if (applyingSaveResult) {
      // The form watcher runs before the next tick; the writes above aren't edits.
      await nextTick()
      applyingSaveResult = false
    }
  }
}

// Before a page first goes live: a list of things worth fixing (prepublish-check.ts, audit
// F5). Warnings only; "Publish anyway" carries on. Not asked on Update of a live page.
async function confirmPrePublish(): Promise<boolean> {
  const problems = prePublishProblems({
    content: form.content,
    seoDescription: form.seoDescription,
    excerpt: form.excerpt,
    ogImage: form.ogImage,
    fieldDefs: fieldDefs.value,
    fields: form.fields as Record<string, unknown>,
    blockFields: type => getBlockDefinition(type)?.fields,
    variantPrices: form.product?.variants.map(v => v.priceMinor) ?? null,
  })
  if (!problems.length) return true
  const scheduling = form.status === 'scheduled'
  return await useConfirm().confirm({
    title: scheduling ? 'Before you schedule this' : 'Before you publish',
    description: 'A few things you might want to fix first:',
    items: problems,
    confirmLabel: scheduling ? 'Schedule anyway' : 'Publish anyway',
    cancelLabel: 'Go back and fix',
    color: 'primary',
  })
}

async function publish() {
  if (savedStatus.value !== 'published' && !await confirmPrePublish()) return
  await save(form.status === 'scheduled' ? 'scheduled' : 'published', { apply: true })
  if (liveChangedVersion.value === null) return
  const replace = await useConfirm().confirm({
    title: 'The live page has changed',
    description: 'Someone changed the live page since you started (another person, an import, or a scheduled task). Update replaces it with your version, including anything they changed. To check first, open History and compare.',
    confirmLabel: 'Replace with my version',
  })
  if (!replace) {
    saveError.value = 'Not updated yet: the live page changed since you started. Your changes are kept.'
    return
  }
  itemVersion.value = liveChangedVersion.value
  await save('published', { apply: true })
}

// Throws away a live page's working copy and goes back to what's on the site.
async function discardWorkingCopy() {
  const ok = await useConfirm().confirm({
    title: 'Discard changes?',
    description: 'Everything changed since the page was last updated is thrown away, and the editor shows the live page again.',
    confirmLabel: 'Discard changes',
    color: 'error',
  })
  if (!ok) return
  await runAction(async () => {
    clearTimeout(autoSaveTimer)
    while (saveInFlight) await saveInFlight.catch(() => {})
    const contentUrl: string = `/api/v1/content/${id.value}`
    await $fetch<{ id: string; version: number }>(contentUrl, { method: 'PATCH', body: { discardDraft: true } })
    workingCopy.value = null
    formSeeded = false
    await refresh()
    dirty.value = false
    forgetBackup()
    saveError.value = ''
    versionConflict.value = false
  }, { successTitle: 'Changes discarded', errorTitle: "Couldn't discard the changes", key: 'discard' })
}

const { run: runAction, isRunning: isActionRunning } = useAdminAction()

// The homepage is the item with the slug `home`; this swaps it in (the old one is kept as a
// draft, `previous-home`) and publishes it.
async function makeHomepage() {
  const ok = await useConfirm().confirm({
    title: 'Make this the homepage?',
    description: 'It becomes what visitors see at your site address and is published. The current homepage is kept as a draft called "Previous home".',
    confirmLabel: 'Make homepage',
  })
  if (!ok) return
  await runAction(async () => {
    // On a live page this is Update too: the homepage swap writes the live page.
    await save(undefined, { apply: true })
    const url: string = `/api/v1/content/${id.value}/make-homepage`
    await $fetch<Record<string, unknown>>(url, { method: 'POST' })
    formSeeded = false
    dirty.value = false
    await refresh()
  }, { successTitle: 'This is now your homepage', errorTitle: "Couldn't make it the homepage", key: 'homepage' })
}

// A draft isn't on the site yet: open it through a preview link instead of a 404.
async function openPreview() {
  if (!canEdit.value) return
  const tab = window.open('about:blank', '_blank')
  await runAction(async () => {
    await save()
    const result = await $fetch<{ url: string }>(`/api/v1/content/${id.value}/preview-link`, { method: 'POST' })
    if (tab) tab.location.href = result.url
    else window.open(result.url, '_blank')
  }, { errorTitle: "Couldn't open a preview", key: 'preview' })
}

async function duplicatePage() {
  if (isNew.value) return
  // The copy is made from what's stored, so unsaved edits used to be left behind without a
  // word (QA GAP-004). A draft is saved first; a live page's copy is the live version.
  const live = form.status === 'published' || Boolean(workingCopy.value)
  if (dirty.value || (live && workingCopy.value)) {
    const ok = await useConfirm().confirm({
      title: live ? 'Duplicate the live page?' : 'Save your changes, then duplicate?',
      description: live
        ? "The copy is made from the live page, without the changes you haven't published yet."
        : 'The copy is made from the saved page, so your changes are saved first.',
      confirmLabel: live ? 'Duplicate live page' : 'Save and duplicate',
    })
    if (!ok) return
    if (!live) await save()
  }
  await runAction(async () => {
    const dupUrl: string = `/api/v1/content/${id.value}/duplicate`
    const res = await $fetch<{ id: string }>(dupUrl, { method: 'POST' })
    await navigateTo(`/admin/content/${res.id}`)
  }, { successTitle: 'Page duplicated as draft', errorTitle: "Couldn't duplicate page", key: 'duplicate' })
}

async function generatePreviewLink() {
  await runAction(async () => {
    const result = await $fetch<{ url: string }>(`/api/v1/content/${id.value}/preview-link`, { method: 'POST' })
    await navigator.clipboard.writeText(result.url)
  }, { successTitle: 'Preview link copied — valid for 48 hours', errorTitle: "Couldn't create preview link" })
}

// Belt-and-suspenders: if the fetch hasn't fired yet when the component mounts
// (can happen in certain Nuxt 4 hydration edge cases), force it now.
onMounted(() => { if (!item.value && !isNew.value) refresh() })

// Below Tailwind's lg, where the sidebar's Publish card stacks under the editor. False during
// SSR and hydration, so the server and first client render agree.
const isNarrowScreen = ref(false)
let narrowQuery: MediaQueryList | undefined
function onNarrowChange() {
  isNarrowScreen.value = narrowQuery?.matches ?? false
}
// While a Canvas block's settings are open on a wide screen, the sidebar folds away and the
// save bar below takes its buttons: beside both the settings panel and the sidebar, the page
// preview was squeezed to a third of the screen (QA GAP-010).
const canvasSettingsOpen = ref(false)
const roomForCanvas = computed(() => canvasSettingsOpen.value && editorMode.value === 'canvas' && !isNarrowScreen.value)
onMounted(() => {
  narrowQuery = window.matchMedia('(max-width: 1023.98px)')
  onNarrowChange()
  narrowQuery.addEventListener('change', onNarrowChange)
})

onUnmounted(() => {
  clearTimeout(autoSaveTimer)
  window.removeEventListener('keydown', onSaveShortcut)
  narrowQuery?.removeEventListener('change', onNarrowChange)
})
</script>

<template>
  <div class="max-w-7xl mx-auto space-y-4">
    <UAlert
      v-if="loadError"
      color="error"
      variant="soft"
      icon="i-lucide-circle-alert"
      title="This item didn't load"
      :description="getErrorMessage(loadError, 'Could not load this item')"
      :actions="[{ label: 'Try again', color: 'error', variant: 'outline', onClick: () => refresh() }]"
    />
    <UAlert
      v-if="isTrashed"
      color="error"
      variant="subtle"
      icon="i-lucide-trash-2"
      title="This is in the Trash"
      data-testid="trashed-notice"
      :description="`It isn't on the site and can't be edited. ${trashedUntil ? `It will be deleted for good on ${trashedUntil}. ` : ''}Restore it to bring it back as a draft.`"
      :actions="item?.canRestore ? [{ label: 'Restore', icon: 'i-lucide-undo-2', color: 'error', variant: 'outline', loading: isActionRunning('restore'), onClick: restoreFromTrash }] : []"
    />
    <UAlert
      v-else-if="!canEdit"
      color="warning"
      variant="subtle"
      icon="i-lucide-lock"
      title="Read-only"
      :description="siteRole.can('author') ? 'Authors can only edit their own drafts and items in review. Ask an editor to make changes to this item.' : 'You have view-only access on this site.'"
    />
    <UAlert
      v-if="othersEditing.length && canEdit"
      color="info"
      variant="subtle"
      icon="i-lucide-users"
      :title="`${othersEditingText} ${othersEditing.length === 1 ? 'is' : 'are'} also editing this`"
      data-testid="editing-others"
      description="Changes save as you type, so whoever saves second is asked to copy their changes and reload. Agree who goes first."
    />
    <UAlert
      v-if="showBackupOffer && canEdit"
      color="warning"
      variant="subtle"
      icon="i-lucide-history"
      title="Unsaved changes found"
      :description="`This browser kept changes from ${formatLocalDateTime(new Date(offeredBackup!.savedAt).toISOString())} that weren't saved.${backupSavedSince ? ' The page has been saved since then, so restoring replaces those newer changes in this form.' : ''}`"
      :actions="[
        { label: 'Restore them', color: 'warning', variant: 'solid', onClick: restoreBackup },
        { label: 'Throw them away', color: 'neutral', variant: 'outline', onClick: throwAwayBackup },
      ]"
      data-testid="backup-offer"
    />
    <!--
      Until the item arrives, a placeholder rather than the empty form: an empty form read as
      "All changes saved" on a blank "Edit page" (QA GAP-004).
    -->
    <div v-if="loadingItem" class="space-y-4" aria-busy="true" data-testid="editor-loading">
      <span class="sr-only">Loading…</span>
      <div class="flex items-center justify-between gap-3">
        <USkeleton class="h-8 w-48" />
        <USkeleton class="h-8 w-64" />
      </div>
      <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div class="lg:col-span-2 space-y-3">
          <USkeleton class="h-12 w-full" />
          <USkeleton class="h-8 w-2/3" />
          <USkeleton class="h-96 w-full" />
        </div>
        <div class="space-y-3">
          <USkeleton class="h-48 w-full" />
          <USkeleton class="h-32 w-full" />
        </div>
      </div>
    </div>
    <template v-else>
    <!-- Top bar -->
    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div class="flex items-center gap-3">
        <UButton :to="`/admin/content?type=${activeTypeSlug}`" variant="ghost" icon="i-lucide-arrow-left" size="sm" aria-label="Back to the list" />
        <EditorSaveStatus :saving="saving" :error="saveError" :last-saved="lastSaved" :dirty="dirty" :is-new="isNew" :not-live="Boolean(workingCopy)" :media-removed="mediaRemovedUnsaved" />
      </div>
      <div class="flex flex-wrap items-center gap-2">
        <!-- Editor mode switcher -->
        <div class="flex items-center rounded-lg border border-gray-200 dark:border-gray-700 overflow-hidden text-xs">
          <button
            class="px-3 py-1.5 flex items-center gap-1.5 transition-colors"
            :class="editorMode === 'tiptap'
              ? 'bg-primary-600 text-white'
              : 'text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800'"
            title="TipTap rich-text editor"
            :disabled="!canEdit"
            @click="switchToTipTap"
          >
            <UIcon name="i-lucide-type" class="w-3.5 h-3.5" />
            Text
          </button>
          <button
            class="px-3 py-1.5 flex items-center gap-1.5 transition-colors"
            :class="editorMode === 'canvas'
              ? 'bg-primary-600 text-white'
              : 'text-gray-500 hover:bg-gray-100 dark:hover:bg-gray-800'"
            title="Canvas visual block editor"
            :disabled="!canEdit"
            @click="switchToCanvas"
          >
            <UIcon name="i-lucide-layout-panel-top" class="w-3.5 h-3.5" />
            Canvas
          </button>
        </div>

        <UButton
          v-if="!isNew && siteRole.can('editor') && !item?.sourceItemId && form.slug !== 'home'"
          variant="ghost"
          size="sm"
          icon="i-lucide-home"
          title="Make this page what visitors see at your site's address"
          :loading="isActionRunning('homepage')"
          @click="makeHomepage"
        >
          Set as homepage
        </UButton>
        <UButton
          v-if="!isNew && siteRole.can('editor') && !item?.sourceItemId"
          variant="ghost"
          size="sm"
          icon="i-lucide-languages"
          :disabled="!aiStatus.available.value"
          :title="aiStatus.available.value ? 'Translate with AI' : aiStatus.message.value"
          @click="showTranslateModal = true"
        >
          Translate
        </UButton>
        <UButton
          v-if="!isNew && canEdit"
          variant="ghost"
          size="sm"
          icon="i-lucide-copy"
          :loading="isActionRunning('duplicate')"
          title="Duplicate this page as a draft copy"
          @click="duplicatePage"
        >
          Duplicate
        </UButton>
        <UButton v-if="!isNew" variant="ghost" size="sm" icon="i-lucide-history" @click="showRevisions = !showRevisions">
          Revisions
        </UButton>
        <UButton
          v-if="!isNew && canEdit"
          variant="outline"
          size="sm"
          icon="i-lucide-link"
          @click="generatePreviewLink"
        >
          Preview link
        </UButton>
        <UBadge
          v-if="itemPageViews !== null && item?.status === 'published'"
          color="neutral"
          variant="soft"
          size="sm"
          class="inline-flex items-center gap-1 tabular-nums"
          title="Page views in the last 30 days"
        >
          <UIcon name="i-lucide-chart-line" class="size-3.5 text-primary-500" />
          {{ itemPageViews.toLocaleString() }} views (30d)
        </UBadge>
        <UButton
          v-if="!isNew && item?.status === 'published'"
          variant="outline"
          size="sm"
          icon="i-lucide-eye"
          :to="item?.publicPath ?? `/${form.slug}`"
          target="_blank"
        >
          View
        </UButton>
        <!-- A live page with unpublished changes: Preview shows them, View shows the site. -->
        <UButton
          v-if="!isNew && canEdit && (item?.status !== 'published' || workingCopy || (isLive && dirty))"
          data-testid="preview-button"
          variant="outline"
          size="sm"
          icon="i-lucide-eye"
          title="Opens a preview of the saved version; only you (and anyone you send the link to, for 48 hours) can see it"
          :loading="isActionRunning('preview')"
          @click="openPreview"
        >
          Preview
        </UButton>
      </div>
    </div>

    <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <!-- Main editor column -->
      <div class="min-w-0 space-y-3" :class="roomForCanvas ? 'lg:col-span-3' : 'lg:col-span-2'">
        <!-- The test id is on a wrapper: extra attributes on this UInput upset hydration. -->
        <div data-testid="content-title">
          <UInput
            v-model="form.title"
            :placeholder="`${typeSingular} title`"
            size="xl"
            :disabled="!canEdit"
            class="text-2xl font-bold"
          />
        </div>

        <UFormField label="Slug" :error="slugProblem ?? undefined">
          <!-- Tidied when you leave the field (spaces → dashes, lowercase), the rule the server applies. -->
          <UInput v-model="form.slug" size="sm" class="font-mono" :disabled="!canEdit" @update:model-value="onSlugInput(String($event ?? ''))" @blur="form.slug = normalizeContentSlug(form.slug) || form.slug" />
          <div v-if="fullAddress" class="mt-1 flex items-center gap-1 text-xs text-gray-500 dark:text-gray-400">
            <span class="truncate font-mono" data-testid="full-address">{{ fullAddress }}</span>
            <UButton size="xs" variant="ghost" color="neutral" icon="i-lucide-copy" aria-label="Copy address" @click="copyAddress" />
          </div>
          <p v-if="item?.sourceItemId" class="mt-1 text-xs text-gray-500 dark:text-gray-400">A translation's address follows the original's.</p>
          <p v-else-if="addressWillRedirect" class="mt-1 text-xs text-amber-700 dark:text-amber-400" data-testid="address-redirect-note">
            Once this is live, the old address will send visitors here automatically.
          </p>
        </UFormField>

        <!-- overflow-clip, not hidden: hidden would stop the Canvas toolbar and settings panel sticking. -->
        <div class="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-800 overflow-clip">
          <!-- TipTap rich-text editor -->
          <EditorContentEditor v-if="editorMode === 'tiptap'" v-model="form.content" :readonly="!canEdit" />

          <!-- Canvas block editor (@nuxflow/canvas) -->
          <component
            :is="resolveComponent('CanvasContentEditor')"
            v-else-if="editorMode === 'canvas'"
            ref="canvasEditorRef"
            v-model="form.content"
            :readonly="!canEdit"
            :ai-instruction="aiInstruction"
            @ai-review="onAiReview"
            @ai-kept="onAiKept"
            @save="canEdit && !saving && save()"
            @settings-open="(open: boolean) => { canvasSettingsOpen = open }"
          />
        </div>
      </div>

      <!-- Sidebar -->
      <div v-show="!roomForCanvas" class="min-w-0 space-y-4" data-testid="editor-sidebar">
        <EditorPublishControls
          :model-value="{ status: form.status, scheduledAt: form.scheduledAt, unpublishAt: form.unpublishAt, publishedAt: form.publishedAt, authorId: form.authorId }"
          :authors="item?.authors"
          :saving="saving"
          :time-zone="siteTimeZone"
          :readonly="!canEdit"
          :saved-status="isNew ? undefined : (savedStatus ?? undefined)"
          :working-copy="workingCopy"
          :discarding="isActionRunning('discard')"
          :error="saveError"
          @update:model-value="v => { form.status = v.status; form.scheduledAt = v.scheduledAt; form.unpublishAt = v.unpublishAt; form.publishedAt = v.publishedAt; form.authorId = v.authorId }"
          @save="save()"
          @publish="publish()"
          @discard="discardWorkingCopy()"
        />

        <EditorInternalNote
          v-if="!isNew && item"
          :item-id="id"
          :note="teamNote"
          :can-note="Boolean(item.canNote)"
          @saved="n => { teamNote = n }"
        />

        <!-- This item's other language versions -->
        <UCard v-if="item?.languages?.length || (!isNew && !item?.sourceItemId && siteRole.can('editor'))">
          <template #header>
            <p class="text-sm font-semibold">Languages</p>
          </template>
          <p class="text-xs text-gray-500 mb-2">
            This is the <strong>{{ item?.sourceItemId ? 'translation' : 'original' }}</strong>{{ item?.locale ? ` (${item.locale})` : '' }}.
          </p>
          <ul class="space-y-1">
            <li v-for="lang in item?.languages ?? []" :key="lang.id" class="flex items-center justify-between gap-2 text-sm">
              <NuxtLink :to="`/admin/content/${lang.id}`" class="truncate text-primary-600 dark:text-primary-400 hover:underline">
                {{ lang.locale ?? '?' }} · {{ lang.title }}
              </NuxtLink>
              <span class="flex items-center gap-1 shrink-0">
                <UBadge v-if="lang.isOriginal" size="xs" variant="soft" color="neutral">Original</UBadge>
                <UBadge size="xs" variant="soft" :color="lang.status === 'published' ? 'success' : 'neutral'" class="capitalize">{{ lang.status }}</UBadge>
              </span>
            </li>
          </ul>
          <EditorLinkTranslation
            v-if="!isNew && !item?.sourceItemId && siteRole.can('editor')"
            :item-id="id"
            :type-slug="item?.typeSlug ?? 'page'"
            :source-locale="item?.locale ?? null"
            @linked="refresh()"
          />
        </UCard>

        <EditorSeoPanel
          :model-value="{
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
          }"
          :title="form.title"
          :slug="form.slug"
          :featured-image="form.ogImage"
          :public-path="item?.slug === form.slug ? item?.publicPath : undefined"
          :content-id="isNew ? undefined : id"
          :body-html="bodyHtml"
          :disabled="!canEdit"
          @update:model-value="v => {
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
          }"
        />

        <UCard v-if="item?.typeHasComments" class="text-sm">
          <div class="flex items-center justify-between gap-3">
            <div>
              <p class="font-medium">Comments</p>
              <p class="text-gray-400 text-xs mt-0.5">
                {{ form.allowComments === null ? 'Inheriting type default (on)' : form.allowComments ? 'Enabled for this post' : 'Disabled for this post' }}
              </p>
            </div>
            <USwitch
              :model-value="form.allowComments ?? true"
              :disabled="!canEdit"
              @update:model-value="form.allowComments = $event"
            />
          </div>
          <div v-if="form.allowComments !== null && canEdit" class="mt-2">
            <UButton variant="ghost" size="xs" class="text-gray-400" @click="form.allowComments = null">
              Reset to type default
            </UButton>
          </div>
        </UCard>

        <UCard v-if="isEpisodeType">
          <EditorPodcastPanel v-model="form.podcast" :disabled="!canEdit" />
        </UCard>

        <UCard v-if="hasAppointmentBlock && activeTypeSlug !== 'event'">
          <EditorAppointmentPanel v-model:intake-form-id="form.intakeFormId" :disabled="!canEdit" />
        </UCard>

        <!-- Bookings data behind these blocks is editor+ (people's details). -->
        <UCard v-if="hasAvailabilityBlock && siteRole.can('editor')">
          <EditorAvailabilityPanel :item-id="id" :disabled="!canEdit" />
        </UCard>

        <UCard v-if="hasProofingGallery && siteRole.can('editor')">
          <EditorGalleryPicksPanel :item-id="id" />
        </UCard>

        <UCard v-if="fieldDefs.length">
          <EditorCustomFieldsPanel v-model="form.fields" :defs="fieldDefs" :disabled="!canEdit" />
        </UCard>

        <!-- Event Settings Panel. A disabled fieldset switches off every control inside for
             people who can't edit this item (the panel has no read-only mode of its own). -->
        <fieldset v-if="activeTypeSlug === 'event'" :disabled="!canEdit" class="m-0 min-w-0 border-0 p-0">
        <EditorEventSettingsPanel
          v-model:event-start-at="form.eventStartAt"
          v-model:event-end-at="form.eventEndAt"
          v-model:event-all-day="form.eventAllDay"
          v-model:event-location="form.eventLocation"
          v-model:event-url="form.eventUrl"
          v-model:event-rsvp-enabled="form.eventRsvpEnabled"
          v-model:event-rsvp-capacity="form.eventRsvpCapacity"
          v-model:event-rsvp-closes-at="form.eventRsvpClosesAt"
          v-model:event-recurrence="form.eventRecurrence"
          v-model:event-price="form.eventPrice"
          v-model:event-currency="form.eventCurrency"
          v-model:event-cancel-hours="form.eventCancelHours"
          v-model:event-passes-allowed="form.eventPassesAllowed"
          v-model:event-pass-credits="form.eventPassCredits"
          v-model:event-teacher-id="form.eventTeacherId"
          v-model:event-room-id="form.eventRoomId"
          v-model:event-rsvp-close-hours="form.eventRsvpCloseHours"
          v-model:event-reminder-hours="form.eventReminderHours"
          v-model:event-second-reminder-hours="form.eventSecondReminderHours"
          v-model:event-status="form.eventStatus"
          v-model:intake-form-id="form.intakeFormId"
          :time-zone="siteTimeZone"
          :item-id="isNew ? undefined : (item?.sourceItemId ?? id)"
          :is-translation="Boolean(item?.sourceItemId)"
        />
        </fieldset>

        <fieldset v-if="form.product" :disabled="!canEdit" class="m-0 min-w-0 border-0 p-0">
          <EditorProductSettingsPanel
            v-model:product="form.product"
            :currency="shopCurrency"
            :saved="!isNew"
          />
        </fieldset>

        <!-- Excerpt & featured image -->
        <UCard class="text-sm">
          <p class="font-medium mb-3">{{ typeSingular }} details</p>
          <div class="space-y-3">
            <UFormField label="Excerpt" class="text-xs">
              <UTextarea
                v-model="form.excerpt"
                placeholder="Brief summary shown in listings and RSS…"
                :rows="3"
                :disabled="!canEdit"
                class="text-sm w-full"
              />
            </UFormField>
            <UFormField label="Featured image" class="text-xs">
              <div class="flex gap-2">
                <UInput
                  v-model="form.ogImage"
                  placeholder="https://…"
                  :disabled="!canEdit"
                  class="text-sm flex-1"
                  @update:model-value="form.featuredAlt = ''; form.featuredFocalX = null; form.featuredFocalY = null"
                />
                <UButton v-if="canEdit" variant="outline" size="sm" icon="i-lucide-image" aria-label="Choose featured image" @click="showImagePicker = true" />
              </div>
              <template v-if="form.ogImage">
                <!-- Click the picture to choose the point that stays in view when it's cropped. -->
                <div class="relative mt-2" :class="canEdit ? 'cursor-crosshair' : ''" data-testid="featured-focal" @click="setFeaturedFocus">
                  <img
                    :src="form.ogImage"
                    alt="Featured image preview"
                    class="w-full h-32 object-cover rounded-lg border border-gray-200 dark:border-gray-700"
                    :style="{ objectPosition: featuredPosition }"
                  >
                  <span
                    v-if="form.featuredFocalX !== null && form.featuredFocalY !== null"
                    class="absolute w-4 h-4 -ml-2 -mt-2 rounded-full border-2 border-white bg-primary-500/80 shadow pointer-events-none"
                    :style="{ left: `${form.featuredFocalX}%`, top: `${form.featuredFocalY}%` }"
                  />
                </div>
                <p v-if="canEdit" class="text-[11px] text-gray-500 mt-1">
                  Click the picture to choose what stays in view when it's cropped.
                  <button v-if="form.featuredFocalX !== null" type="button" class="text-primary-500 hover:underline" @click="form.featuredFocalX = null; form.featuredFocalY = null">Use the middle</button>
                </p>
                <UInput
                  v-model="form.featuredAlt"
                  placeholder="Describe the picture (alt text)"
                  aria-label="Featured image alt text"
                  :disabled="!canEdit"
                  class="text-sm w-full mt-2"
                />
              </template>
            </UFormField>
          </div>
        </UCard>

        <EditorTermPicker
          v-model="form.termIds"
          :content-type="activeTypeSlug"
          :disabled="!canEdit"
          :title="form.title"
          :body-text="bodyText"
        />

        <UCard v-if="!isNew">
          <EditorRelatedContent :content-id="id" />
        </UCard>

        <EditorRevisionHistory
          v-if="showRevisions && !isNew"
          :content-id="id"
          :can-edit="canEdit"
          :saved-version="itemVersion"
          @restored="onRevisionRestored"
        />
      </div>
    </div>

    <!--
      Below lg the Publish card sits under the whole editor, a long scroll away on a Canvas
      page. Rendered only when narrow (not just hidden), so wide screens have one set of
      these buttons and one save status. Also while a Canvas block's settings are open, when
      the sidebar folds away to give the page room (roomForCanvas). The negative offsets cancel <main>'s padding.
    -->
    <div
      v-if="(isNarrowScreen || roomForCanvas) && canEdit"
      class="sticky -bottom-4 md:-bottom-6 z-20 -mx-4 -mb-4 md:-mx-6 md:-mb-6 flex items-center justify-between gap-3 px-4 py-2 bg-white dark:bg-gray-900 border-t border-gray-200 dark:border-gray-800"
      data-testid="editor-save-bar"
    >
      <EditorSaveStatus class="min-w-0 truncate" :saving="saving" :error="saveError" :last-saved="lastSaved" :dirty="dirty" :is-new="isNew" :not-live="Boolean(workingCopy)" :media-removed="mediaRemovedUnsaved" />
      <div class="flex shrink-0 gap-2">
        <UButton variant="outline" size="sm" :loading="saving" @click="save()">
          {{ form.status === 'draft' ? 'Save draft' : 'Save' }}
        </UButton>
        <UButton v-if="siteRole.can('editor')" size="sm" :loading="saving" @click="publish()">
          {{ form.status === 'scheduled' ? 'Schedule' : (isLive && form.status === 'published' ? 'Update' : 'Publish') }}
        </UButton>
        <!-- Authors can't publish; the side card's Submit for review, here too. -->
        <UButton v-else-if="form.status !== 'review'" size="sm" :loading="saving" data-testid="save-bar-submit-review" @click="form.status = 'review'; save()">
          Submit for review
        </UButton>
      </div>
    </div>
    </template>

    <!-- Image picker modal -->
    <UModal v-model:open="showImagePicker" title="Select featured image">
      <template #body>
        <EditorMediaPicker @select="pickFeaturedImage" />
      </template>
    </UModal>

    <!-- Translate modal -->
    <UModal v-model:open="showTranslateModal" title="Translate">
      <template #body>
        <EditorTranslateModal
          v-if="!isNew"
          :content-item-id="id"
          :source-locale="item?.locale"
          :existing-locales="(item?.languages ?? []).flatMap(l => l.locale ? [l.locale] : [])"
          @translated="(newId: string) => onTranslated(newId)"
          @close="showTranslateModal = false"
        />
      </template>
    </UModal>
  </div>
</template>

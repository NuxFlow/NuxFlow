import { inject, type Component, type InjectionKey, type Ref } from 'vue'
import type { AiPageEditRequest, AiPageEditResponse, CanvasContent, FieldOptionSource, SelectOption } from './types'
import type { AiInstruction } from './editor/useAiImprove'

/** A post as the Posts block lists it (GET /api/public/posts in NuxFlow). */
export interface CanvasPostItem {
  id: string
  title: string
  path: string
  excerpt: string | null
  ogImage: string | null
  /** CSS object-position from the featured image's focal point, null = the middle. */
  ogImagePosition?: string | null
  publishedAt: string | null
  /** The type's custom fields, formatted ("Price", "£250,000"), when the listing has a type. */
  details?: Array<{ key: string; label: string; text: string }>
}

/** The business's Google reviews, for the Google Reviews block. */
export interface CanvasGoogleReviews {
  name: string
  rating: number | null
  count: number
  url: string | null
  reviews: Array<{ author: string; authorUrl: string | null; photo: string | null; rating: number; text: string; when: string }>
}

/** A holiday let's booked nights: `start` is the first night, `end` the day the guests leave. */
export interface CanvasAvailability {
  /** Today's date (YYYY-MM-DD), so the calendar greys out the past. */
  today: string
  booked: Array<{ start: string; end: string }>
}

/** A client's favourites in a Gallery block with "Let clients pick favourites". */
export interface CanvasGalleryPicks {
  pickerName: string
  photos: string[]
  note: string | null
  submittedAt: string | null
}

export interface CanvasGalleryPicksSave {
  path: string
  block: string
  /** A random token the browser keeps, so each person edits only their own picks. */
  token: string
  name: string
  photos: string[]
  note?: string
  /** "Send my picks" — tells the site's team. */
  submit?: boolean
}

/** A custom field a listing can be filtered by (Admin → Content types → "Use as a filter"). */
export interface CanvasPostFilter {
  key: string
  label: string
  type: 'number' | 'boolean' | 'select' | 'multiselect'
  options?: string[]
  prefix?: string
  suffix?: string
}

/** An event as the Calendar block shows it (GET /api/public/events in NuxFlow). */
export interface CanvasEventItem {
  id: string
  slug?: string
  title: string
  /** The event's own page. */
  path?: string
  excerpt?: string | null
  eventStartAt: string
  eventEndAt?: string | null
  eventAllDay?: boolean | null
  eventLocation?: string | null
  eventUrl?: string | null
  /** Its "Add to calendar" file. */
  icsUrl?: string
  /** Visitors can RSVP on its page. */
  rsvp?: boolean
  /** Which date of a repeating event this is. */
  date?: string | null
  /** Per place, when it's paid. */
  price?: number | null
  currency?: string | null
  /** Its terms in the taxonomy asked for. */
  terms?: Array<{ slug: string; name: string }>
  /** Postponed or cancelled is shown next to its title. */
  status?: 'scheduled' | 'postponed' | 'cancelled'
  /** Its teacher and room (NuxFlow: Admin → Teachers and rooms). */
  teacher?: { id: string; name: string } | null
  room?: { id: string; name: string } | null
}

/** One link of a menu for the Links block (CanvasHost.loadMenu): its address already worked out. */
export interface CanvasMenuLink {
  id: string
  label: string
  /** Empty for a heading (a label over the links under it). */
  href: string
  target: '_self' | '_blank'
  rel?: string
  /** A Lucide icon name (shown as i-lucide-<name>). */
  icon?: string
  /** Top-level items only. */
  children?: CanvasMenuLink[]
}

export interface CanvasClassPass {
  id: string
  name: string
  description?: string | null
  credits: number
  price: number
  currency: string
  validDays?: number | null
  /** Only sold to someone who has never bought from the site. */
  introOnly?: boolean
  /** The kinds of class it can be spent on. Empty or absent: any class. */
  onlyFor?: string[]
}

export interface CanvasEventsQuery {
  limit: number
  /** Overlapping this window, as ISO 8601. Without one: what's coming up, or `past`. */
  from?: string
  to?: string
  past?: boolean
  /** Adds each event's terms in this taxonomy. */
  taxonomy?: string
}

export interface CanvasEventList {
  events: CanvasEventItem[]
  /** The site's time zone, which every time is shown in. */
  timeZone: string
  /** The site's calendar subscription address. */
  feedUrl?: string
}

/** A product as the Products and Product blocks show it (GET /api/public/shop in NuxFlow). */
export interface CanvasProductCard {
  id: string
  title: string
  path: string
  excerpt: string | null
  image: string | null
  /** Ready to show, in the shop's currency: "£12.00" or "From £12.00". */
  price: string
  /** The "was" price, struck through. */
  compareAt: string | null
  available: boolean
  /** Its one variant, when it has exactly one, so it can go straight in the basket. */
  variantId?: string | null
  variantLabel?: string | null
}

export interface CanvasProductsQuery {
  limit: number
  /** A collection's slug; its sub-collections' products are included. */
  collection?: string
  /** Particular products, by slug, in this order. */
  slugs?: string[]
  /** Page number, from 1, of `limit` products each. */
  page?: number
  sort?: 'newest' | 'price-asc' | 'price-desc' | 'name'
  /** Words in a product's name or summary. */
  search?: string
}

/** One page of products, with how many match in all. */
export interface CanvasProductPage {
  products: CanvasProductCard[]
  total: number
}

export interface CanvasPostsQuery {
  limit: number
  type?: string
  taxonomy?: string
  term?: string
  /** Custom-field filters as `f.<key>` / `f.<key>.min|max` query values. */
  filters?: Record<string, string>
  /** `f.<key>` (low first) or `-f.<key>` (high first), a number field. */
  sort?: string
}

export interface CanvasPageRequest {
  description: string
  tone: string
  pageGoal: string
}

/**
 * Everything this package needs from the app it runs in: data for the blocks that list
 * site content, the editor's AI actions, and two app components. The app provides one
 * instance at its root (`provide(canvasHostKey, …)`, NuxFlow's app/plugins/canvas-host.ts),
 * so no block or editor component knows an API path. Methods throw an `Error` whose
 * message is fit to show the user.
 */
/**
 * How the site looks, for the editor's frame: what a public page's <head> adds on top of
 * the app's own stylesheets. Only stylesheet URLs and CSS text — never markup.
 */
export interface CanvasSiteStyles {
  /** Stylesheets to link (web fonts, usually), in order. */
  links: string[]
  /** CSS to add after them, in order (appearance settings, then the theme). */
  styles: string[]
  /** The site's colour scheme; 'auto' follows the visitor's (here, the editor's) choice. */
  darkMode: 'light' | 'dark' | 'auto'
}

/** A block's loaded data (see CanvasHost.blockData and useBlockData()). */
export interface CanvasLoadedData<T> {
  data: Ref<T | undefined>
  pending: Ref<boolean>
  error: Ref<unknown>
  refresh(): Promise<void>
}

export interface CanvasLoadOptions {
  /**
   * Load again in the browser once the page is showing: for data a cached page could have
   * wrong (stock, places left), still rendered on the server for search engines.
   */
  refreshOnMount?: boolean
}

export interface CanvasTemplateRecord {
  id: string
  name: string
  description?: string | null
  kind: 'section' | 'global' | 'page_template'
  blocks: Array<Record<string, unknown>>
}

export interface CanvasHost {
  /**
   * Loads a data block's content so it's in the server-rendered (and cached) page and reused
   * while the page hydrates, then again whenever `key` changes. Called synchronously from a
   * block's setup, through useBlockData(). NuxFlow implements it with useAsyncData; without
   * it, blocks load in the browser only.
   */
  blockData?<T>(key: () => string, load: () => Promise<T>, opts?: CanvasLoadOptions): CanvasLoadedData<T>
  listPosts(query: CanvasPostsQuery): Promise<CanvasPostItem[]>
  /** The custom-field filters a listing of this content type offers; [] for none. */
  listPostFilters?(type: string): Promise<CanvasPostFilter[]>
  /** The site's Google reviews (Settings → Business), or null when they aren't set up. */
  googleReviews?(): Promise<CanvasGoogleReviews | null>
  /** A holiday let's booked nights, for the published page at `path` (Availability calendar block). */
  availability?(path: string): Promise<CanvasAvailability>
  /** Client proofing: a visitor's own saved picks in a gallery, or null. */
  loadGalleryPicks?(query: { path: string; block: string; token: string }): Promise<CanvasGalleryPicks | null>
  /** Client proofing: saves (or, with `submit`, sends) a visitor's picks. */
  saveGalleryPicks?(input: CanvasGalleryPicksSave): Promise<{ count: number; submitted: boolean }>
  listEvents(query: CanvasEventsQuery): Promise<CanvasEventList>
  /** A menu from Admin → Navigation by id, in the page's language, or null when it's gone. */
  loadMenu?(menuId: string): Promise<CanvasMenuLink[] | null>
  /** The class passes on sale, and where to go to buy one. */
  listClassPasses?(): Promise<{ passes: CanvasClassPass[]; canBuy: boolean }>
  /** Products on sale; an empty list where the site has no shop. */
  listProducts?(query: CanvasProductsQuery): Promise<CanvasProductCard[]>
  /** Like listProducts, with the total for paging (the Products block's search, sort and pages). */
  listProductPage?(query: CanvasProductsQuery): Promise<CanvasProductPage>
  /** Puts a one-variant product in the visitor's basket. */
  addToBasket?(product: CanvasProductCard): void
  /** Choices for a field with a `source` (forms, content types, taxonomies, products, tiers, pages…), for the editor. */
  listFieldOptions?(source: FieldOptionSource, context?: Record<string, unknown>): Promise<SelectOption[]>
  /** Alternative wordings of `text` for the inline AI menu. */
  improveText(text: string, instruction: AiInstruction): Promise<string[]>
  /**
   * An AI suggestion the person has just applied in the editor (a reworded field), so the
   * app can record that AI helped when the page is next saved. Nothing is saved here.
   */
  aiApplied?(change: { kind: string; summary: string }): void
  /** A whole Canvas page from a description (the editor's "Generate with AI"). */
  generatePage(request: CanvasPageRequest): Promise<CanvasContent>
  /** Edits to the page in the editor from an instruction ("Change this page with AI"). Nothing is saved. */
  editPage?(request: AiPageEditRequest): Promise<AiPageEditResponse>
  /** Focal point of a media-library image, as percentages (0–100) from the top left. */
  suggestFocalPoint(url: string): Promise<{ focalX: number; focalY: number }>
  /**
   * The player URL for a Cloudflare Stream video that may be private (playable only with
   * a signed link): a signed player URL, or null when the video is public and its plain
   * URL works. `blockId`/`path` name the Video block on the public page being viewed
   * (empty inside the editor, where the signed-in team member is the authorization).
   */
  videoPlaybackUrl?(request: { streamId: string; blockId: string; path: string }): Promise<string | null>
  /** The site's theme and appearance, so the editor shows a page as it looks live. */
  siteStyles?(): Promise<CanvasSiteStyles>
  /** Optional site features used by BlockPicker to hide unused blocks (shop, class passes). */
  pickerFeatures?(): Promise<{ shop: boolean; classPasses: boolean }>
  /** Reusable Canvas sections, synced global blocks, and whole-page templates. */
  listTemplates?(kind?: 'section' | 'global' | 'page_template'): Promise<CanvasTemplateRecord[]>
  saveTemplate?(input: { name: string; description?: string; kind: 'section' | 'global' | 'page_template'; blocks: Array<Record<string, unknown>> }): Promise<CanvasTemplateRecord>
  updateTemplate?(id: string, input: { name?: string; description?: string | null; blocks?: Array<Record<string, unknown>> }): Promise<CanvasTemplateRecord>
  deleteTemplate?(id: string): Promise<void>
  /** Media library picker dialog — emits `select(PickedMedia)` / `selectMany(PickedMedia[])`. */
  mediaPicker?: Component
  /** The Appointment block's time picker and booking form (props: `block`, `askPhone`). */
  appointmentBooking?: Component
  /**
   * The Availability block's enquiry form for the nights a visitor picked (props: `block`,
   * `arrive`, `leave` as YYYY-MM-DD, `nights`, `maxGuests`, `datesText`; emits `cancel`, `sent`).
   */
  availabilityEnquiry?: Component
  /** The website chatbot's conversation, for the Chat block (prop: `heading`). Renders nothing while the site's chatbot is off. */
  chatPanel?: Component
  /** Dictation button — emits `transcribed(text)`. */
  voiceInput?: Component
}

export const canvasHostKey: InjectionKey<CanvasHost> = Symbol('nuxflow:canvas-host')

export function useCanvasHost(): CanvasHost {
  const host = inject(canvasHostKey, null)
  if (!host) throw new Error('@nuxflow/canvas: no CanvasHost provided — the app must provide(canvasHostKey, …) at its root')
  return host
}

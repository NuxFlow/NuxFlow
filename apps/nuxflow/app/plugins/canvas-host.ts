/**
 * Provides @nuxflow/canvas's CanvasHost (packages/canvas/src/host.ts) — the one place the
 * package's blocks and editor reach this app's API and components. Universal: the Posts
 * and Calendar blocks inject it during SSR too.
 */

import { defineAsyncComponent, onMounted, type Ref } from 'vue'
import { canvasHostKey, type AiPageEditResponse, type CanvasAvailability, type CanvasClassPass, type CanvasMenuLink, type CanvasContent, type CanvasEventList, type CanvasHost, type CanvasTemplateRecord, type CanvasGalleryPicks, type CanvasGoogleReviews, type CanvasPostFilter, type CanvasPostItem, type CanvasProductCard, type CanvasSiteStyles } from '@nuxflow/canvas'
import type { AdminFormsResponse } from '#shared/lib/form-types'
import { menuForVisitor, menuLinkHref, menuLinkRel, type AdminMenu, type MenuItem, type MenuLink } from '#shared/lib/menu-types'

// Every method rejects with an Error carrying the server's own message, which the package
// shows to the user as-is.
async function call<T>(request: () => Promise<T>, fallback: string): Promise<T> {
  try {
    return await request()
  } catch (e: unknown) {
    throw new Error(getErrorMessage(e, fallback), { cause: e })
  }
}

export default defineNuxtPlugin((nuxtApp) => {
  // Public reads that data blocks make while the page renders on the server must carry the
  // visitor's Host header (the site is resolved from it), which a plain $fetch doesn't.
  const publicFetch = import.meta.server ? useRequestFetch() : $fetch

  const noteEditorAiChange = useNoteEditorAiChange()
  const host: CanvasHost = {
    // Data blocks load through useAsyncData, so their content is in the server-rendered
    // (and cached) page and reused while it hydrates; a changed key loads again.
    blockData<T>(key: () => string, load: () => Promise<T>, opts: { refreshOnMount?: boolean } = {}) {
      const hydrating = nuxtApp.isHydrating
      const { data, pending, error, refresh } = useAsyncData(() => `canvas:${key()}`, load)
      // Stock and places left can change after the page was cached: check again once shown.
      if (opts.refreshOnMount && import.meta.client && hydrating) onMounted(() => { void refresh() })
      return { data: data as Ref<T | undefined>, pending, error: error as Ref<unknown>, refresh: () => refresh() }
    },
    async listPosts({ filters, ...query }) {
      const data = await call(() => publicFetch<{ posts?: CanvasPostItem[] }>('/api/public/posts', { query: { ...query, ...filters } }), 'Could not load posts')
      return data.posts ?? []
    },
    async googleReviews() {
      const data = await call(() => publicFetch<{ reviews: CanvasGoogleReviews | null }>('/_nuxflow/google-reviews'), 'Could not load the reviews')
      return data.reviews
    },
    async availability(path) {
      return call(() => publicFetch<CanvasAvailability>('/_nuxflow/availability', { query: { path } }), 'Could not load the calendar')
    },
    async loadGalleryPicks(query) {
      const data = await call(() => $fetch<{ picks: CanvasGalleryPicks | null }>('/_nuxflow/gallery-picks', { query }), 'Could not load your picks')
      return data.picks
    },
    async saveGalleryPicks(input) {
      return call(() => $fetch<{ count: number; submitted: boolean }>('/_nuxflow/gallery-picks', { method: 'POST', body: { action: 'save', ...input } }), input.submit ? 'Could not send your picks' : 'Could not save your picks')
    },
    async listPostFilters(type) {
      const data = await call(() => publicFetch<{ filters?: CanvasPostFilter[] }>('/api/public/posts', { query: { type, limit: 1 } }), 'Could not load filters')
      return data.filters ?? []
    },
    async listEvents({ limit, from, to, past, taxonomy }) {
      const data = await call(() => publicFetch<Partial<CanvasEventList>>('/api/public/events', { query: { limit, from, to, past: past ? '1' : undefined, taxonomy } }), 'Could not load events')
      return { events: data.events ?? [], timeZone: data.timeZone ?? 'UTC', feedUrl: data.feedUrl }
    },
    async listProducts({ limit, collection, slugs }) {
      try {
        const data = await publicFetch<{ products?: CanvasProductCard[] }>('/api/public/shop', { query: { limit, collection, slugs: slugs?.join(',') } })
        return data.products ?? []
      }
      catch (e: unknown) {
        // 404: the site's shop is off, which is nothing to sell rather than a failure.
        if (getErrorStatus(e) === 404) return []
        throw new Error(getErrorMessage(e, 'Could not load products'), { cause: e })
      }
    },
    async listProductPage({ limit, collection, page, sort, search }) {
      try {
        const data = await publicFetch<{ products?: CanvasProductCard[]; total?: number }>('/api/public/shop', { query: { limit, collection, page, sort, search: search || undefined } })
        return { products: data.products ?? [], total: data.total ?? 0 }
      }
      catch (e: unknown) {
        if (getErrorStatus(e) === 404) return { products: [], total: 0 }
        throw new Error(getErrorMessage(e, 'Could not load products'), { cause: e })
      }
    },
    addToBasket(product) {
      if (!product.variantId) return
      nuxtApp.runWithContext(() => useCart().add({
        variantId: product.variantId!,
        quantity: 1,
        title: product.title,
        label: product.variantLabel ?? '',
        price: product.price,
        image: product.image,
        path: product.path,
      }))
    },
    async loadMenu(menuId) {
      // In the page's language: links to originals go to that language's translations.
      const query = nuxtApp.runWithContext(() => useMenuLocaleQuery().value)
      const url: string = `/api/public/menus/${encodeURIComponent(menuId)}`
      const data = await call(() => publicFetch<{ items: MenuItem[] } | null>(url, { query }), 'Could not load the menu')
      if (!data) return null
      // A block is part of the cached page, so it only shows the items meant for everyone.
      const toLink = (l: MenuLink): CanvasMenuLink => ({
        id: l.id,
        label: l.label,
        href: menuLinkHref(l),
        target: l.target === '_blank' ? '_blank' : '_self',
        ...(menuLinkRel(l) ? { rel: menuLinkRel(l) } : {}),
        ...(l.icon ? { icon: l.icon } : {}),
      })
      return menuForVisitor(data.items ?? [], null).map(i => ({ ...toLink(i), children: i.children.map(toLink) }))
    },
    async listClassPasses() {
      return call(() => publicFetch<{ passes: CanvasClassPass[]; canBuy: boolean }>('/api/public/class-passes'), 'Could not load passes')
    },
    async listFieldOptions(source, context) {
      if (source === 'forms') {
        const data = await call(() => $fetch<AdminFormsResponse>('/api/v1/forms'), 'Could not load your forms')
        return data.forms
          .filter(f => f.slug !== 'contact')
          .map(f => ({ value: f.slug, label: f.status === 'active' ? f.name : `${f.name} (${f.status === 'draft' ? 'draft' : 'closed'})` }))
      }
      if (source === 'content-types') {
        const data = await call(() => $fetch<{ types: Array<{ slug: string; name: string }> }>('/api/v1/content-types'), 'Could not load content types')
        return (data.types ?? []).map(t => ({ value: t.slug, label: t.name }))
      }
      if (source === 'taxonomies') {
        const data = await call(() => $fetch<{ taxonomies: Array<{ slug: string; name: string }> }>('/api/v1/taxonomies'), 'Could not load taxonomies')
        return (data.taxonomies ?? []).map(t => ({ value: t.slug, label: t.name }))
      }
      if (source === 'terms' || source === 'collections') {
        const taxSlug = source === 'collections' ? 'collection' : String(context?.taxonomy ?? '').trim()
        if (!taxSlug) return []
        const taxData = await call(() => $fetch<{ taxonomies: Array<{ id: string; slug: string }> }>('/api/v1/taxonomies'), 'Could not load taxonomies')
        const tax = (taxData.taxonomies ?? []).find(t => t.slug === taxSlug)
        if (!tax) return []
        const termUrl: string = `/api/v1/taxonomies/${tax.id}/terms`
        const termData = await call(() => $fetch<{ terms: Array<{ slug: string; name: string }> }>(termUrl), 'Could not load terms')
        return (termData.terms ?? []).map(t => ({ value: t.slug, label: t.name }))
      }
      if (source === 'products') {
        const url: string = '/api/v1/content'
        const data = await call(() => $fetch<{ items: Array<{ slug: string; title: string }> }>(url, { query: { type: 'product', limit: 200 } }), 'Could not load products')
        return (data.items ?? []).map(p => ({ value: p.slug, label: p.title }))
      }
      if (source === 'tiers') {
        const data = await call(() => $fetch<{ tiers: Array<{ name: string; active?: boolean }> }>('/api/v1/memberships'), 'Could not load membership tiers')
        return (data.tiers ?? []).map(t => ({ value: t.name, label: t.active === false ? `${t.name} (inactive)` : t.name }))
      }
      if (source === 'menus') {
        const data = await call(() => $fetch<{ menus: AdminMenu[] }>('/api/v1/menus'), 'Could not load your menus')
        const PLACES: Record<string, string> = { header: 'header', footer: 'footer', sidebar: 'sidebar' }
        return data.menus.map(m => ({
          value: m.id,
          label: [m.name, m.location ? `(${PLACES[m.location] ?? m.location})` : '', m.locale ? `[${m.locale}]` : ''].filter(Boolean).join(' '),
        }))
      }
      if (source === 'pages') {
        const url: string = '/api/v1/content'
        const data = await call(() => $fetch<{ items: Array<{ slug: string; title: string; typeSlug?: string; type?: { slug?: string } }> }>(url, { query: { limit: 200 } }), 'Could not load pages')
        return (data.items ?? []).map((item) => {
          const typeSlug = item.typeSlug ?? item.type?.slug ?? 'page'
          const path = item.slug === 'home' && typeSlug === 'page'
            ? '/'
            : typeSlug === 'post'
              ? `/blog/${item.slug}`
              : typeSlug === 'page'
                ? `/${item.slug}`
                : `/${typeSlug}/${item.slug}`
          return { value: path, label: `${item.title} (${path})` }
        })
      }
      return []
    },
    aiApplied(change) {
      noteEditorAiChange(change)
    },
    async improveText(text, instruction) {
      const data = await call(() => $fetch<{ alternatives?: string[] }>('/api/v1/ai/improve', { method: 'POST', body: { text, instruction } }), 'AI request failed')
      return data.alternatives ?? []
    },
    generatePage(request) {
      return call(() => $fetch<CanvasContent>('/api/v1/ai/generate-canvas', { method: 'POST', body: request }), 'Generation failed')
    },
    editPage(request) {
      return call(() => $fetch<AiPageEditResponse>('/api/v1/ai/generate-canvas', { method: 'POST', body: request }), 'The AI could not change the page')
    },
    suggestFocalPoint(url) {
      return call(() => $fetch<{ focalX: number; focalY: number }>('/api/v1/ai/suggest-focal-point', { method: 'POST', body: { url } }), 'Could not suggest a focal point')
    },
    async videoPlaybackUrl({ streamId, blockId, path }) {
      const data = await call(() => $fetch<{ url: string | null }>('/api/public/video-playback', { query: { video: streamId, block: blockId || undefined, path } }), 'Could not load the video')
      return data.url
    },
    async siteStyles() {
      return call(() => $fetch<CanvasSiteStyles>('/_nuxflow/editor-styles'), "Could not load the site's theme")
    },
    pickerFeatures: (() => {
      // Kept for a minute, and fetched past the browser's cache (`no-cache` revalidates):
      // the public site answer may be five minutes old, so switching the shop on left its
      // blocks out of the picker until it expired (QA BUG-023).
      let cached: { shop: boolean; classPasses: boolean } | null = null
      let cachedAt = 0
      let inFlight: Promise<{ shop: boolean; classPasses: boolean }> | null = null
      return async () => {
        if (cached && Date.now() - cachedAt < 60_000) return cached
        if (!inFlight) {
          inFlight = Promise.all([
            publicFetch<{ shop?: unknown | null }>('/api/public/site', { cache: 'no-cache' }).catch(() => null),
            publicFetch<{ passes?: unknown[] }>('/api/public/class-passes', { cache: 'no-cache' }).catch(() => null),
          ]).then(([site, passes]) => {
            cachedAt = Date.now()
            cached = {
              shop: site ? Boolean(site.shop) : false,
              classPasses: (passes?.passes?.length ?? 0) > 0,
            }
            return cached
          }).finally(() => {
            inFlight = null
          })
        }
        return inFlight
      }
    })(),
    async listTemplates(kind) {
      const url: string = '/api/v1/canvas-templates'
      const data = await call(() => $fetch<{ templates?: Array<{ id: string; name: string; description?: string | null; kind: 'section' | 'global' | 'page_template'; blocks: Array<Record<string, unknown>> }> }>(url, { query: kind ? { kind } : undefined }), 'Could not load saved templates')
      return data.templates ?? []
    },
    async saveTemplate(input) {
      const url: string = '/api/v1/canvas-templates'
      return call(() => $fetch<CanvasTemplateRecord>(url, { method: 'POST', body: input }), 'Could not save template')
    },
    async updateTemplate(id, input) {
      const url: string = `/api/v1/canvas-templates/${id}`
      return call(() => $fetch<CanvasTemplateRecord>(url, { method: 'PATCH', body: input }), 'Could not update template')
    },
    async deleteTemplate(id) {
      const url: string = `/api/v1/canvas-templates/${id}`
      await call(() => $fetch<Record<string, unknown>>(url, { method: 'DELETE' }), 'Could not delete template')
    },
    // Lazy, so visitors never download admin-only components. `.then(m => m.default)`: a bare
    // import() server-renders as an empty comment in the Workers build (see lazyBlock(), QA BUG-009).
    mediaPicker: defineAsyncComponent(() => import('~/components/editor/MediaPicker.vue').then(m => m.default)),
    appointmentBooking: defineAsyncComponent(() => import('~/components/public/AppointmentBooking.vue').then(m => m.default)),
    availabilityEnquiry: defineAsyncComponent(() => import('~/components/public/AvailabilityEnquiry.vue').then(m => m.default)),
    chatPanel: defineAsyncComponent(() => import('~/components/public/ChatInline.vue').then(m => m.default)),
    voiceInput: defineAsyncComponent(() => import('~/components/ai/VoiceInput.vue').then(m => m.default)),
  }
  nuxtApp.vueApp.provide(canvasHostKey, host)
})

import { defineEventHandler, getHeader, getRouterParam, sendRedirect, setHeader } from 'h3'
import { useDb, useReplicaDb, type Db } from '../../../utils/db'
import { eventResourcesById, toPublicEventResource } from '../../../utils/event-resources'
import { contentItems, contentTaxonomyTerms, contentTypes, media, sites, users } from '@nuxflow/db/schema'
import { and, asc, desc, eq, gt, inArray, isNull, lt, ne, sql } from 'drizzle-orm'
import { describeRecurrence, upcomingOccurrences } from '@nuxflow/canvas/events'
import { withEdgeCache } from '../../../utils/edge-cache'
import { findRedirect } from '../../../utils/redirect-cache'
import { findPreviewItem } from '../../../utils/preview'
import { getContentDraft, itemWithDraft } from '../../../utils/content-drafts'
import { findPublishedPage, parseLocalePath } from '../../../utils/public-page'
import { effectiveItemRobots, getSeoSettings, publicPathForItem, robotsSaysNoindex } from '../../../utils/seo'
import { shareImageDescription, shareImagePath } from '../../../../shared/lib/share-image'
import { getPublicItemTerms, termArchivePath } from '../../../utils/taxonomy'
import { checkContentAccess } from '../../../utils/content-access'
import { requireSiteId } from '../../../utils/site-context'
import { markPrivateVideos } from '../../../utils/stream'
import { hidePrivateServiceProps } from '../../../../shared/lib/appointments'
import { addGalleryCameraDetails } from '../../../utils/gallery-camera'
import { resolveGlobalBlocks } from '../../../utils/global-blocks'
import { collectMediaVariants, extractImageUrlsFromContent } from '../../../utils/media-variants'
import { pageDetails, parseFieldDefs } from '../../../../shared/lib/custom-fields'
import { parseEpisode } from '../../../../shared/lib/podcast'
import { addVimeoGalleryThumbnails, describePageVideos, hasVideoBlocks } from '../../../utils/video-seo'
import { eventIcsPath } from '../../../utils/event-feed'
import { loadProduct, toPublicProduct } from '../../../utils/products'
import { getShopSettingsFromDb } from '../../../utils/shop'
import { PAGE_REDIRECT_HEADER, type PublicPage, type PublicPageRedirect } from '../../../../shared/lib/public-page-types'
import { resolveBooleanSetting, resolveStringSetting } from '../../../utils/settings'
import { getCommentSettings, isCommentsAutoClosed } from '../../../utils/comment-settings'
import { queueNotFoundHit } from '../../../utils/not-found-log'
import { featuredImagePosition, parseFeaturedImage } from '../../../../shared/lib/featured-image'

type ContentItemRow = typeof contentItems.$inferSelect

export default defineEventHandler(async (event) => {
  // Redirect/locale/content lookups below are anonymous, read-only, and already
  // edge-cached (or gate-checked fresh regardless, see checkContentAccess) — safe to read
  // from a D1 read replica when one is enabled (see the "D1 read replication" note on
  // useReplicaDb in server/utils/db.ts). checkContentAccess's own subscription check
  // deliberately resolves its own primary-DB instance below rather than reusing this one,
  // since membership access needs read-after-write freshness a replica can't guarantee.
  const db = useReplicaDb(event)
  const siteId = requireSiteId(event)
  const slug = getRouterParam(event, 'slug')!

  // Check redirects first
  const redirect = await findRedirect(db, siteId, `/${slug}`)
  if (redirect) {
    if (redirect.statusCode === 410) throw httpError({ status: 410, message: 'Gone' })
    // In-app navigation (PublicContentPage) asks for the rule as data: a real 301 here was
    // silently followed by the browser's fetch to the target's HTML page, so clicking a link
    // to a renamed page rendered a broken page instead of moving to the new address.
    if (getHeader(event, PAGE_REDIRECT_HEADER) === 'json') {
      setHeader(event, 'Cache-Control', 'private, no-store')
      return { redirect: { to: redirect.to, statusCode: redirect.statusCode } } satisfies PublicPageRedirect
    }
    return sendRedirect(event, redirect.to, redirect.statusCode)
  }

  // Locale-prefixed URLs ("es/my-page", or just "es") resolve to a linked translation —
  // see parseLocalePath/findPublishedPage in utils/public-page.ts (shared with the
  // Markdown alternate in middleware/06.markdown.ts so both resolve identically).
  const { locale: requestedLocale, slug: actualSlug } = await parseLocalePath(db, siteId, slug)

  // Draft preview (a link from the editor's "Preview link" button — see
  // api/preview/[token].get.ts): a valid token for exactly this slug serves that item
  // regardless of status. Checked before the published lookup so previewing an edited
  // draft never falls back to something else. Never cached, never indexed, not counted
  // as a page view, and not membership-gated — the token itself is the authorization.
  const previewItem = await findPreviewItem(event, useDb(event), siteId, actualSlug, requestedLocale)
  if (previewItem) {
    setHeader(event, 'Cache-Control', 'private, no-store')
    setHeader(event, 'X-Robots-Tag', 'noindex')
    // A live page with unpublished changes previews as those changes (content-drafts.ts).
    const draft = previewItem.status === 'published' ? await getContentDraft(useDb(event), siteId, previewItem.id) : null
    const shown = draft ? itemWithDraft(previewItem, draft.data) : previewItem
    const response = await assemblePageResponse(useDb(event), shown, siteId)
    return { ...response, robots: 'noindex,nofollow' }
  }

  const primaryDb = useDb(event)
  const page = await findPublishedPage(primaryDb, siteId, actualSlug, requestedLocale)

  if (!page) {
    const referer = getHeader(event, 'referer')
    queueNotFoundHit(event, siteId, `/${slug}`, referer)
    throw notFound()
  }

  // If this is a translation whose source item is more restrictive (e.g. legacy rows
  // before source-to-translation sync), enforce the source item's gate as well.
  let gateTarget = { id: page.id, sourceItemId: page.sourceItemId, visibility: page.visibility, settings: page.settings as Record<string, unknown> | null }
  if (page.sourceItemId) {
    const sourceGate = await primaryDb.query.contentItems.findFirst({
      where: and(eq(contentItems.id, page.sourceItemId), eq(contentItems.siteId, siteId)),
      columns: { visibility: true, settings: true },
    })
    if (sourceGate && sourceGate.visibility !== 'public' && page.visibility === 'public') {
      gateTarget = { id: page.id, sourceItemId: page.sourceItemId, visibility: sourceGate.visibility, settings: sourceGate.settings as Record<string, unknown> | null }
    }
  }

  const gate = await checkContentAccess(event, gateTarget, siteId)
  // Private pages are never accessible via the public API — return 404 without leaking existence.
  if (gate?.blocked && gate.reason === 'private') {
    setHeader(event, 'Cache-Control', 'private, no-store')
    setHeader(event, 'X-Robots-Tag', 'noindex, nofollow')
    throw notFound()
  }
  // Password-protected page (client gallery): 401 with just enough to render the password
  // form — never the content. Never cached or indexed.
  if (gate?.blocked && gate.reason === 'password') {
    setHeader(event, 'Cache-Control', 'private, no-store')
    setHeader(event, 'X-Robots-Tag', 'noindex, nofollow')
    throw unauthorized('This page is password protected', { passwordRequired: true, title: page.title })
  }
  if (gate?.blocked) {
    setHeader(event, 'Cache-Control', 'private, no-store')
    setHeader(event, 'X-Robots-Tag', 'noindex, nofollow')
    // While the site has paused new memberships, say so on the paywall rather than
    // offering a Subscribe button that the checkout would then refuse.
    const paused = await resolveBooleanSetting(event, 'payments.signups_disabled')
    const signupsPaused = paused ? (await resolveStringSetting(event, 'payments.signups_disabled_message') || 'New memberships are paused at the moment.') : null
    throw httpError({
      status: 402,
      // `reason: 'tier'` = signed in with a membership that doesn't include this page.
      data: { gated: true, reason: gate.reason, requiredTier: gate.requiredTier, tiers: gate.tiers, signupsPaused },
    })
  }

  // Member-gated pages that passed the gate are per-caller (the response depends on the
  // requester's session/subscription, not just the URL), so they must never be shared via
  // the edge cache — gating is always evaluated fresh above, on every request, before the
  // cache is ever consulted. Only genuinely public pages are eligible for the edge cache below.
  const isGated = gateTarget.visibility === 'members' || gateTarget.visibility === 'password'
  if (isGated) {
    setHeader(event, 'Cache-Control', 'private, no-store')
    if (gateTarget.visibility === 'password') {
      setHeader(event, 'X-Robots-Tag', 'noindex, nofollow')
      return { ...(await assemblePageResponse(primaryDb, page, siteId)), robots: 'noindex,nofollow' }
    }
    return assemblePageResponse(primaryDb, page, siteId)
  }

  setHeader(event, 'Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400')
  return withEdgeCache(event, 3600, () => assemblePageResponse(primaryDb, page, siteId))
})

async function assemblePageResponse(db: Db, page: ContentItemRow, siteId: string): Promise<PublicPage> {
  // Content type, author, source-page, site-locale, and SEO-settings lookups are all
  // independent of each other (they only need `page`, already resolved above), so run
  // them as one round trip each in parallel instead of sequentially.
  // Video blocks: each Stream video marked private or public (the block fetches a signed
  // link for a private one), and every public video described for VideoObject structured
  // data. Both depend only on the stored content and library, so they're fine to edge-cache.
  const expandedContent = await resolveGlobalBlocks(db, siteId, page.content)
  const hasVideo = hasVideoBlocks(expandedContent)
  const sourceId = page.sourceItemId || page.id
  const [type, authorUser, sourcePageResolved, siblings, site, seo, ownTerms, content, videos, commentSettings] = await Promise.all([
    page.typeId
      ? db.query.contentTypes.findFirst({
          where: and(eq(contentTypes.id, page.typeId), eq(contentTypes.siteId, siteId)),
          columns: { hasComments: true, slug: true, name: true, singularName: true, schema: true },
        })
      : Promise.resolve(null),
    page.authorId
      ? db.query.users.findFirst({
          where: eq(users.id, page.authorId),
          columns: { id: true, name: true, image: true, bio: true, website: true },
        })
      : Promise.resolve(null),
    // Scoped to this site and to published items: this feeds the public language switcher,
    // so it must never reveal the slug of another tenant's item or of an unpublished one.
    // A public translation must also never inherit metadata from a gated/private source.
    page.sourceItemId
      ? db.query.contentItems.findFirst({
          where: and(
            eq(contentItems.id, page.sourceItemId),
            eq(contentItems.siteId, siteId),
            eq(contentItems.status, 'published'),
            ...(page.visibility === 'public' ? [eq(contentItems.visibility, 'public')] : []),
          ),
          columns: { locale: true, slug: true, eventStartAt: true, eventEndAt: true, eventAllDay: true, eventLocation: true, eventUrl: true, eventRsvpEnabled: true, eventRecurrence: true, eventPrice: true, eventCurrency: true, eventStatus: true, eventTeacherId: true, eventRoomId: true, fields: true, settings: true, ogImage: true, metaRobots: true, visibility: true },
        })
      : Promise.resolve(null),
    db.query.contentItems.findMany({
      where: and(
        eq(contentItems.siteId, siteId),
        eq(contentItems.sourceItemId, sourceId),
        eq(contentItems.status, 'published'),
      ),
      columns: { locale: true, slug: true, metaRobots: true, visibility: true },
    }),
    db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { locale: true, timezone: true } }),
    getSeoSettings(db, siteId),
    getPublicItemTerms(db, siteId, page.id),
    // An appointment's video-call link is for the booking emails only, never the page.
    // Video Gallery tiles get their Vimeo thumbnails here, so they're in the cached page.
    (hasVideo ? markPrivateVideos(db, siteId, expandedContent).then(c => addVimeoGalleryThumbnails(c)) : Promise.resolve(expandedContent)).then(hidePrivateServiceProps)
      // Gallery blocks with "Show camera details" get each photo's EXIF line (never stored).
      .then(c => addGalleryCameraDetails(db, siteId, c)),
    hasVideo
      ? describePageVideos(db, siteId, expandedContent, {
          title: page.title,
          description: page.seoDescription || page.excerpt,
          publishedAt: page.publishedAt,
          updatedAt: page.updatedAt,
        })
      : Promise.resolve([]),
    getCommentSettings(db, siteId),
  ])
  const defaultLocale = site?.locale || 'en'

  // A product's options and prices; a translation shows its original's. Only while the shop
  // is on, so switching it off hides every product's price and buy button at once.
  const shop = type?.slug === 'product' ? await getShopSettingsFromDb(db, siteId) : null
  const product = shop?.enabled
    ? toPublicProduct(page.sourceItemId ?? page.id, await loadProduct(db, siteId, page.sourceItemId ?? page.id), shop, defaultLocale)
    : null

  // A translation that hasn't been tagged itself shows its original's terms — the
  // archives it links to are shared across languages.
  const termRows = ownTerms.length === 0 && page.sourceItemId && sourcePageResolved
    ? await getPublicItemTerms(db, siteId, page.sourceItemId)
    : ownTerms
  const terms = termRows.map(t => ({ ...t, path: termArchivePath(t.taxonomySlug, t.termSlug) }))

  // Site-wide off switch overrides everything; otherwise per-item override takes precedence,
  // and null means "inherit from content type".
  const itemHasComments = page.allowComments !== null && page.allowComments !== undefined
    ? page.allowComments
    : (type?.hasComments ?? false)
  const hasComments = commentSettings.enabled && itemHasComments
  const commentsClosed = hasComments && isCommentsAutoClosed(page.publishedAt, commentSettings.autoCloseDays)

  const author: { id: string; name: string; image: string | null; bio: string | null; website: string | null } | null = authorUser ?? null

  // Previous / next and related posts for published public blog posts.
  const isPublicOriginalPost = type?.slug === 'post' && !page.sourceItemId && page.visibility === 'public' && Boolean(page.typeId)
  const navFields = {
    title: contentItems.title, slug: contentItems.slug, locale: contentItems.locale, publishedAt: contentItems.publishedAt, ogImage: contentItems.ogImage, excerpt: contentItems.excerpt,
    // Only the featured image's details, never the rest of settings.
    featuredImage: sql<string | null>`json_extract(${contentItems.settings}, '$.featuredImage')`,
  }
  type NavRow = { title: string; slug: string; locale: string; publishedAt: string | null; ogImage: string | null; excerpt: string | null; featuredImage: string | null }
  const toNavLink = (r: NavRow) => ({
    title: r.title,
    path: publicPathForItem({ slug: r.slug, locale: r.locale }, defaultLocale),
    publishedAt: r.publishedAt,
    ogImage: r.ogImage,
    ogImagePosition: featuredImagePosition(parseFeaturedImage(r.featuredImage)),
    excerpt: r.excerpt,
  })
  const basePostWhere = isPublicOriginalPost
    ? and(
        eq(contentItems.siteId, siteId),
        eq(contentItems.typeId, page.typeId!),
        eq(contentItems.status, 'published'),
        eq(contentItems.visibility, 'public'),
        isNull(contentItems.sourceItemId),
      )
    : undefined

  const [prevRow, nextRow, relatedRows] = isPublicOriginalPost && basePostWhere
    ? await Promise.all([
        page.publishedAt
          ? db.select(navFields).from(contentItems)
              .where(and(basePostWhere, lt(contentItems.publishedAt, page.publishedAt)))
              .orderBy(desc(contentItems.publishedAt)).limit(1).then(r => r[0] ?? null)
          : Promise.resolve(null),
        page.publishedAt
          ? db.select(navFields).from(contentItems)
              .where(and(basePostWhere, gt(contentItems.publishedAt, page.publishedAt)))
              .orderBy(asc(contentItems.publishedAt)).limit(1).then(r => r[0] ?? null)
          : Promise.resolve(null),
        (async () => {
          const termIds = [...new Set(ownTerms.map(t => t.termId))]
          const picked: Array<NavRow & { id: string }> = []
          if (termIds.length) {
            const shared = await db.select({ id: contentItems.id, ...navFields, shared: sql<number>`count(*)` })
              .from(contentItems)
              .innerJoin(contentTaxonomyTerms, eq(contentTaxonomyTerms.contentItemId, contentItems.id))
              .where(and(basePostWhere, ne(contentItems.id, page.id), inArray(contentTaxonomyTerms.termId, termIds)))
              .groupBy(contentItems.id)
              .orderBy(desc(sql`count(*)`), desc(contentItems.publishedAt))
              .limit(3)
            picked.push(...shared)
          }
          if (picked.length < 3) {
            const exclude = [page.id, ...picked.map(p => p.id)]
            const recent = await db.select({ id: contentItems.id, ...navFields })
              .from(contentItems)
              .where(and(basePostWhere, sql`${contentItems.id} NOT IN (${sql.join(exclude.map(e => sql`${e}`), sql`, `)})`))
              .orderBy(desc(contentItems.publishedAt))
              .limit(3 - picked.length)
            picked.push(...recent)
          }
          return picked
        })(),
      ])
    : [null, null, []]
  const prevPost = prevRow ? toNavLink(prevRow) : null
  const nextPost = nextRow ? toNavLink(nextRow) : null
  const relatedPosts = relatedRows.map(toNavLink)

  // Resolve available translations for the switcher
  const availableLocales: Array<{ locale: string; slug: string; rawSlug: string }> = []
  const sourcePage = page.sourceItemId
    ? sourcePageResolved
    : page
  // Versions search engines may index — the only ones hreflang may name (the language
  // switcher still offers every published version).
  const hreflangLocales = new Set<string>()
  const indexableVersion = (v: { metaRobots?: string | null; visibility?: string | null }) =>
    v.visibility === 'public' && !robotsSaysNoindex(v.metaRobots)

  if (sourcePage) {
    availableLocales.push({
      locale: sourcePage.locale || defaultLocale,
      slug: sourcePage.slug,
      rawSlug: sourcePage.slug,
    })
    if (indexableVersion(sourcePage)) hreflangLocales.add(sourcePage.locale || defaultLocale)

    siblings.forEach((s) => {
      if (indexableVersion(s)) hreflangLocales.add(s.locale)
      availableLocales.push({
        locale: s.locale,
        slug: sourcePage.slug, // clean prefix routing uses parent slug
        rawSlug: s.slug,
      })
    })
  }

  // The item's own public path (translations live at /{locale}/{source slug}, the
  // homepage at /) and its hreflang alternates — computed here so the page, the sitemap,
  // and the Markdown alternate all agree on one URL per item.
  const path = publicPathForItem({ slug: page.slug, locale: page.locale, sourceSlug: sourcePage && sourcePage !== page ? sourcePage.slug : null }, defaultLocale)
  const hreflangVersions = availableLocales.filter(l => hreflangLocales.has(l.locale))
  const alternates = hreflangVersions.length > 1
    ? hreflangVersions.map(l => ({
        locale: l.locale,
        path: publicPathForItem({ slug: l.rawSlug, locale: l.locale, sourceSlug: l.rawSlug === l.slug ? null : l.slug }, defaultLocale),
      }))
    : []

  // An older translation has no event details of its own, so it shows its original's. RSVPs
  // are always the original's list, however many languages the event is in.
  const eventSource = page.eventStartAt ? page : sourcePageResolved
  const rsvpSource = sourcePageResolved ?? page
  // A series is described by its rule; the dates shown and in structured data are the next one.
  const recurrence = rsvpSource.eventRecurrence ?? null
  // Search engines want each date of a series as its own Event, so the next few go out too.
  const nextDates = recurrence && eventSource?.eventStartAt
    ? upcomingOccurrences({ eventStartAt: eventSource.eventStartAt, eventEndAt: eventSource.eventEndAt, eventAllDay: eventSource.eventAllDay }, recurrence, site?.timezone || 'UTC', 6)
    : []
  const nextDate = nextDates[0] ?? null
  // Teachers and rooms are the original's, like its bookings.
  // The next date's own place, teacher and room when it was changed on its own.
  const nextChange = nextDate?.change
  const teacherId = nextChange?.teacherId !== undefined ? nextChange.teacherId : rsvpSource.eventTeacherId
  const roomId = nextChange?.roomId !== undefined ? nextChange.roomId : rsvpSource.eventRoomId
  const eventResources = eventSource?.eventStartAt ? await eventResourcesById(db, siteId, [teacherId, roomId]) : new Map()

  // The featured image's alt text comes from the media library, read live, so describing
  // a picture in Media updates every page that uses it.
  const ogImage = page.ogImage || sourcePageResolved?.ogImage || null
  // Alt text and focal point set with the image on the item it came from (the original's
  // for a translation without its own image); the library's alt text when none is set.
  const ogImageMeta = parseFeaturedImage(page.ogImage ? page.settings : sourcePageResolved?.settings)
  const pageImageUrls = extractImageUrlsFromContent(content, [
    ogImage,
    author?.image,
    prevPost?.ogImage,
    nextPost?.ogImage,
    ...(relatedPosts ?? []).map(p => p.ogImage),
  ])
  // The library row also gives the picture's size, sent as og:image:width/height so a
  // social network can lay out the card before fetching the image.
  const [ogImageRow, mediaVariants] = await Promise.all([
    ogImage
      ? db.select({ altText: media.altText, width: media.width, height: media.height }).from(media)
          .where(and(eq(media.siteId, siteId), eq(media.url, ogImage))).limit(1)
          .then(rows => rows[0] ?? null)
      : Promise.resolve(null),
    collectMediaVariants(db, siteId, pageImageUrls),
  ])
  const ogImageAlt = ogImageMeta.alt || ogImageRow?.altText || null

  return {
    id: page.id,
    title: page.title,
    slug: page.slug,
    path,
    locale: page.locale || defaultLocale,
    defaultLocale,
    content,
    excerpt: page.excerpt,
    seoTitle: page.seoTitle,
    seoDescription: page.seoDescription,
    socialTitle: typeof (page.settings as Record<string, unknown> | null)?.socialTitle === 'string'
      ? ((page.settings as Record<string, unknown>).socialTitle as string).trim() || null
      : null,
    socialDescription: typeof (page.settings as Record<string, unknown> | null)?.socialDescription === 'string'
      ? ((page.settings as Record<string, unknown>).socialDescription as string).trim() || null
      : null,
    socialImage: (typeof (page.settings as Record<string, unknown> | null)?.socialImage === 'string' && ((page.settings as Record<string, unknown>).socialImage as string).trim())
      ? ((page.settings as Record<string, unknown>).socialImage as string).trim()
      : (typeof (sourcePageResolved?.settings as Record<string, unknown> | null)?.socialImage === 'string'
          ? ((sourcePageResolved!.settings as Record<string, unknown>).socialImage as string).trim() || null
          : null),
    schemaType: (typeof (page.settings as Record<string, unknown> | null)?.schemaType === 'string' && ((page.settings as Record<string, unknown>).schemaType as string).trim())
      ? ((page.settings as Record<string, unknown>).schemaType as string).trim()
      : (typeof (sourcePageResolved?.settings as Record<string, unknown> | null)?.schemaType === 'string'
          ? ((sourcePageResolved!.settings as Record<string, unknown>).schemaType as string).trim() || null
          : null),
    // A translation without its own picture shows its original's.
    ogImage,
    ogImageAlt,
    ogImageWidth: ogImageRow?.width ?? null,
    ogImageHeight: ogImageRow?.height ?? null,
    ogImagePosition: featuredImagePosition(ogImageMeta),
    // A picture of the title (SEO audit C3) for a page with no image of its own; the page
    // shares it unless it has a share image. Never the homepage, which keeps the site's default.
    autoShareImage: !ogImage && seo.autoShareImages && page.slug !== 'home' ? shareImagePath(page.id, page.title, shareImageDescription({ socialDescription: (page.settings as Record<string, unknown> | null)?.socialDescription, seoDescription: page.seoDescription, excerpt: page.excerpt })) : null,
    canonicalUrl: page.canonicalUrl,
    metaRobots: page.metaRobots,
    // Effective robots directive: the item's own override, else the site's per-content-
    // type default, else (site-wide noindex) noindex — null means index,follow.
    robots: effectiveItemRobots({ metaRobots: page.metaRobots, typeSlug: type?.slug }, seo),
    publishedAt: page.publishedAt,
    updatedAt: page.updatedAt,
    type: type ? { slug: type.slug, name: type.singularName || type.name } : null,
    event: eventSource?.eventStartAt
      ? {
          startAt: nextDate?.startAt ?? eventSource.eventStartAt,
          endAt: nextDate ? nextDate.endAt : eventSource.eventEndAt,
          repeats: recurrence ? describeRecurrence(recurrence, site?.locale || undefined) : null,
          ...(nextDates.length > 1 ? { upcoming: nextDates.map(d => ({ startAt: d.startAt, endAt: d.endAt })) } : {}),
          price: (rsvpSource.eventPrice ?? 0) > 0 ? rsvpSource.eventPrice : null,
          currency: (rsvpSource.eventPrice ?? 0) > 0 ? rsvpSource.eventCurrency || 'USD' : null,
          allDay: eventSource.eventAllDay,
          location: nextChange?.location !== undefined ? nextChange.location : eventSource.eventLocation,
          url: eventSource.eventUrl,
          teacher: teacherId ? toPublicEventResource(eventResources.get(teacherId)) : null,
          room: roomId ? toPublicEventResource(eventResources.get(roomId)) : null,
          timeZone: site?.timezone || 'UTC',
          // Kept on the original, like its bookings: a translation says what the original says.
          status: rsvpSource.eventStatus === 'postponed' || rsvpSource.eventStatus === 'cancelled' ? rsvpSource.eventStatus : 'scheduled',
          rsvp: Boolean(rsvpSource.eventRsvpEnabled) && !(rsvpSource.eventStatus === 'postponed' || rsvpSource.eventStatus === 'cancelled'),
          // The calendar file is public, so it's only offered for a public event.
          icsUrl: page.visibility === 'public' ? eventIcsPath(page.sourceItemId ?? page.id) : null,
        }
      : null,
    hasComments,
    commentsClosed,
    author,
    terms,
    videos,
    product,
    // The type's custom fields (Admin → Content types), formatted for reading. A translation
    // without values of its own shows its original's.
    // An episode's audio (Settings → Podcast), for the site-wide player. A translation without
    // its own audio plays its original's.
    episode: parseEpisode(page.settings) ?? (sourcePageResolved ? parseEpisode((sourcePageResolved as { settings?: unknown }).settings) : null),
    details: pageDetails(parseFieldDefs(type?.schema), page.fields ?? sourcePageResolved?.fields, page.locale || defaultLocale),
    availableLocales,
    alternates,
    prevPost,
    nextPost,
    relatedPosts,
    ...(Object.keys(mediaVariants).length > 0 ? { mediaVariants } : {}),
  }
}

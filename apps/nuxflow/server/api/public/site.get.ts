import { defineEventHandler, setHeader } from 'h3'
import { COOKIE_BANNER_KEY, parseCookieBannerSettings, publicCookieBanner } from '../../../shared/lib/cookie-banner'
import type { H3Event } from 'h3'
import { useReplicaDb } from '../../utils/db'
import { sites, siteSettings, dynamicPlugins, media, taxonomies } from '@nuxflow/db/schema'
import { and, asc, eq, inArray } from 'drizzle-orm'
import { withEdgeCache } from '../../utils/edge-cache'
import { parseShopConfig, SHOP_CONFIG_KEY, SHOP_ENABLED_KEY } from '../../utils/shop'
import { settingToBoolean } from '../../utils/settings'
import { notFound } from '../../utils/response'
import { getSeoSettings, siteBaseUrl } from '../../utils/seo'
import { getActiveLocales } from '../../utils/locale-cache'
import { absoluteUrl } from '../../utils/media-url'
import { getAnalyticsEngine, getWorkersAiBinding } from '../../utils/cf-env'
import { getPlanAllowedFeatures, getSitePlan } from '../../utils/hosting-plans'
import { planFeature } from '../../../shared/lib/hosting-plan-limits'
import { SIGNUP_SETTING_KEY } from '../../utils/mailing-list'
import { parseSignupSettings, publicSignupSettings } from '../../../shared/lib/signup-prompt'
import { parseBusinessInfo } from '@nuxflow/canvas/business'
import { BUSINESS_SETTING_KEY, hasBusinessDetails } from '../../utils/business'
import { PODCAST_SETTING_KEY } from '../../utils/podcast'
import { parsePodcastSettings } from '../../../shared/lib/podcast'
import type { PublicSite } from '../../../shared/lib/public-site-types'
import { FOOTER_MODE_KEY, parseFooterMode } from '../../../shared/lib/footer-mode'
import { parseColorMode } from '../../../shared/lib/theme-customizer'
import { CHATBOT_SETTING_KEY, parseChatbotSettings, publicChatbotSettings } from '../../../shared/lib/chatbot'
import { parseSiteTranslations, SITE_TRANSLATIONS_KEY } from '../../../shared/lib/site-translations'
import { getSiteTurnstile } from '../../utils/turnstile'

const FRONTEND_KEYS = [
  'site.tagline', 'blog.title', 'blog.posts_per_page', 'site.date_format', 'site.week_starts_on',
  'frontend.show_header', 'frontend.show_color_toggle', 'theme.dark_mode', 'frontend.show_search',
  'frontend.show_sticky_header', 'frontend.always_hamburger_menu', 'frontend.show_reading_time', 'frontend.show_updated_date', 'frontend.show_toc',
  'frontend.show_listen', 'frontend.show_share_buttons', 'frontend.logo_size',
  'auth.allow_public_registration', 'appearance.favicon_url', 'appearance.logo_url',
  'appearance.logo_dark_url', 'appearance.logo_alt', 'appearance.footer_text',
  'appearance.show_footer_social', FOOTER_MODE_KEY, 'push.vapid_public_key',
  'layout.header_block', 'layout.footer_block', 'media.enable_image_transformations',
  SIGNUP_SETTING_KEY, SHOP_ENABLED_KEY, SHOP_CONFIG_KEY, BUSINESS_SETTING_KEY,
  PODCAST_SETTING_KEY, CHATBOT_SETTING_KEY, COOKIE_BANNER_KEY, SITE_TRANSLATIONS_KEY,
] as const

const CACHE_MAX_AGE = 300

async function buildPayload(event: H3Event, siteId: string): Promise<PublicSite> {
  const db = useReplicaDb(event)
  const [site, rows, activePlugin, seo, locales, taxonomyRows, plan] = await Promise.all([
    db.query.sites.findFirst({
      where: eq(sites.id, siteId),
      columns: { name: true, domain: true, locale: true, timezone: true, status: true },
    }),
    db.query.siteSettings.findMany({
      where: and(eq(siteSettings.siteId, siteId), inArray(siteSettings.key, [...FRONTEND_KEYS])),
      columns: { key: true, value: true },
    }),
    // Cheap existence check (LIMIT 1 via findFirst) mirroring dynamic-plugins.client.ts's
    // own `p.isActive && p.hasClient` filter.
    db.query.dynamicPlugins.findFirst({
      where: and(eq(dynamicPlugins.siteId, siteId), eq(dynamicPlugins.isActive, true), eq(dynamicPlugins.hasClient, true)),
      columns: { id: true },
    }),
    getSeoSettings(db, siteId),
    getActiveLocales(db, siteId),
    db.select({ slug: taxonomies.slug, name: taxonomies.name }).from(taxonomies)
      .where(eq(taxonomies.siteId, siteId)).orderBy(asc(taxonomies.name)),
    getSitePlan(db, siteId),
  ])
  if (!site) notFound()
  // The default share image's library row gives its size and alt text (og:image:width/
  // height/alt), so a social network can lay the card out before fetching the picture.
  const ogImageRow = seo.ogImage
    ? await db.select({ altText: media.altText, width: media.width, height: media.height }).from(media)
        .where(and(eq(media.siteId, siteId), eq(media.url, seo.ogImage))).limit(1)
        .then(r => r[0] ?? null)
    : null

  const kvMap = Object.fromEntries(rows.map(r => [r.key, r.value]))
  const allowedFeatures = getPlanAllowedFeatures(plan)
  const transformsIncluded = !plan || plan[planFeature('imageTransformations').column] === true
  const shopIncluded = !allowedFeatures || allowedFeatures.shop === true
  const chatbotIncludedInPlan = !allowedFeatures || allowedFeatures.chatbot === true
  const shopOn = shopIncluded && settingToBoolean(kvMap[SHOP_ENABLED_KEY])
  const shopConfig = parseShopConfig(kvMap[SHOP_CONFIG_KEY])
  const canonicalBase = siteBaseUrl(seo, site.domain)

  const rawPerPage = Number(kvMap['blog.posts_per_page'])
  const postsPerPage = Number.isInteger(rawPerPage) && rawPerPage >= 1 && rawPerPage <= 50 ? rawPerPage : 10
  const rawDateFormat = kvMap['site.date_format']
  const dateFormat: PublicSite['dateFormat'] = rawDateFormat === 'short' || rawDateFormat === 'long' || rawDateFormat === 'iso' ? rawDateFormat : 'medium'
  const weekStartsOn: 0 | 1 = kvMap['site.week_starts_on'] === 0 || kvMap['site.week_starts_on'] === '0' ? 0 : 1

  const { status, ...siteInfo } = site

  return {
    ...siteInfo,
    maintenanceMode: status === 'maintenance',
    tagline: (typeof kvMap['site.tagline'] === 'string' && kvMap['site.tagline'].trim()) ? kvMap['site.tagline'].trim() : null,
    blogTitle: (typeof kvMap['blog.title'] === 'string' && kvMap['blog.title'].trim()) ? kvMap['blog.title'].trim() : null,
    postsPerPage,
    dateFormat,
    weekStartsOn,
    showHeader: (kvMap['frontend.show_header'] as boolean | undefined) !== false,
    // A site that forces light or dark (Settings → Appearance) has nothing to toggle.
    showColorToggle: (kvMap['frontend.show_color_toggle'] as boolean | undefined) !== false && parseColorMode(kvMap['theme.dark_mode']) === 'auto',
    showSearch: (kvMap['frontend.show_search'] as boolean | undefined) !== false,
    showStickyHeader: (kvMap['frontend.show_sticky_header'] as boolean | undefined) !== false,
    alwaysHamburgerMenu: kvMap['frontend.always_hamburger_menu'] === true || kvMap['frontend.always_hamburger_menu'] === 'true',
    // Settings → Business: the Opening Hours block and the layout's LocalBusiness data.
    business: (() => { const info = parseBusinessInfo(kvMap[BUSINESS_SETTING_KEY]); return hasBusinessDetails(info) ? info : null })(),
    // Settings → Podcast: the layout links its feed for podcast apps and browsers.
    podcast: (() => { const p = parsePodcastSettings(kvMap[PODCAST_SETTING_KEY]); return p.enabled ? { title: p.title, feedUrl: '/podcast.xml', contentType: p.contentType } : null })(),
    showReadingTime: (kvMap['frontend.show_reading_time'] as boolean | undefined) !== false,
    showUpdatedDate: (kvMap['frontend.show_updated_date'] as boolean | undefined) !== false,
    showToc: (kvMap['frontend.show_toc'] as boolean | undefined) !== false,
    showListen: (kvMap['frontend.show_listen'] as boolean | undefined) !== false && getWorkersAiBinding(event) !== null,
    showShareButtons: (kvMap['frontend.show_share_buttons'] as boolean | undefined) !== false,
    allowPublicRegistration: settingToBoolean(kvMap['auth.allow_public_registration']),
    logoSize: (kvMap['frontend.logo_size'] as string | undefined) ?? 'md',
    faviconUrl: (kvMap['appearance.favicon_url'] as string | undefined) ?? null,
    logoUrl: (kvMap['appearance.logo_url'] as string | undefined) ?? null,
    logoDarkUrl: (kvMap['appearance.logo_dark_url'] as string | undefined) || null,
    logoAlt: (typeof kvMap['appearance.logo_alt'] === 'string' && kvMap['appearance.logo_alt'].trim()) ? kvMap['appearance.logo_alt'].trim() : null,
    footerText: (typeof kvMap['appearance.footer_text'] === 'string' && kvMap['appearance.footer_text'].trim()) ? kvMap['appearance.footer_text'].trim() : null,
    showFooterSocial: (kvMap['appearance.show_footer_social'] as boolean | undefined) !== false,
    footerMode: parseFooterMode(kvMap[FOOTER_MODE_KEY]),
    canonicalBase,
    // The site's own key, or the platform's for a customer site on the sites domain.
    turnstileSiteKey: (await getSiteTurnstile(event))?.siteKey ?? null,
    vapidPublicKey: (typeof kvMap['push.vapid_public_key'] === 'string' && kvMap['push.vapid_public_key'].trim()) ? kvMap['push.vapid_public_key'].trim() : null,
    // Block id (from the block registry — see useBlockRegistry.ts) that a
    // dynamic plugin registered to own this layout region, e.g. 'my-theme/header'.
    // Unset/unresolvable → the layout falls back to the built-in component.
    headerBlockId: (kvMap['layout.header_block'] as string | undefined) || null,
    footerBlockId: (kvMap['layout.footer_block'] as string | undefined) || null,
    // Default OFF — see NuxImage.vue. An operator must explicitly opt in once they've
    // completed the one-time "enable Image Transformations + Resize Images from Any
    // Origin" step in their Cloudflare dashboard (Settings → Media); serving
    // /cdn-cgi/image/... URLs before that step is done would just 404 every image.
    imageTransformsEnabled: transformsIncluded && (kvMap['media.enable_image_transformations'] as boolean | undefined) === true,
    // Lets dynamic-plugins.client.ts skip its own plugin-listing fetch entirely on the
    // (common) plugin-free site — see the query above for exactly what this reflects.
    hasPlugins: Boolean(activePlugin),
    // Visitor analytics are being recorded (the AE binding exists), so the browser sends
    // its page-view beacon — page-views.client.ts stays silent otherwise.
    pageViews: getAnalyticsEngine(event) !== null,
    // Settings → Cookies: the banner's mode and wording.
    cookieBanner: publicCookieBanner(parseCookieBannerSettings(kvMap[COOKIE_BANNER_KEY])),
    // Every locale the site has content in (the default one included) — lets the
    // [taxonomySlug]/[termSlug] route recognize /es/about as a translated page rather
    // than a taxonomy archive.
    locales: [...new Set([site.locale || 'en', ...locales])],
    // Lets the catch-all route render /{taxonomy} as that taxonomy's overview page.
    // Purged by every taxonomy create/rename/delete (purgeTaxonomyCache).
    taxonomies: taxonomyRows,
    // Mailing-list signup texts for the popup and the Signup box block (Admin → Mailing
    // list). The reward and list-sync settings are left out — see publicSignupSettings().
    signup: publicSignupSettings(parseSignupSettings(kvMap[SIGNUP_SETTING_KEY])),
    // The website chatbot's bubble (Admin → Chatbot); null while it's off or not in the plan.
    chatbot: chatbotIncludedInPlan ? publicChatbotSettings(parseChatbotSettings(kvMap[CHATBOT_SETTING_KEY])) : null,
    // The shop (Admin → Shop), for the cart and product pages; null while it's off.
    shop: shopOn ? { currency: shopConfig.currency, pricesIncludeTax: shopConfig.pricesIncludeTax } : null,
    // Site-wide SEO defaults (Admin → SEO) consumed by app.vue / layouts / pages.
    seo: {
      title: seo.title,
      description: seo.description,
      ogImage: seo.ogImage ? absoluteUrl(seo.ogImage, canonicalBase) : '',
      ogImageWidth: ogImageRow?.width ?? null,
      ogImageHeight: ogImageRow?.height ?? null,
      ogImageAlt: ogImageRow?.altText || null,
      twitterHandle: seo.twitterHandle,
      socialProfiles: seo.socialProfiles,
      verification: seo.verification,
      noindex: seo.noindex,
      noindexTaxonomies: seo.noindexTaxonomies,
      thinTermMinItems: seo.thinTermMinItems,
      markdownEnabled: seo.markdownEnabled && seo.aiCrawlers !== 'disallow',
    },
    translations: (() => {
      const t = parseSiteTranslations(kvMap[SITE_TRANSLATIONS_KEY])
      return Object.keys(t).length ? t : undefined
    })(),
  }
}

export default defineEventHandler(async (event) => {
  const siteId = event.context.siteId
  if (!siteId) notFound()

  // Fetched on effectively every client-side page navigation for header/footer chrome.
  // Cached at the edge (Cloudflare Cache API) — TTL-only, no explicit invalidation on
  // settings save, matching the same window this route already promises via
  // Cache-Control below.
  setHeader(event, 'Cache-Control', `public, max-age=${CACHE_MAX_AGE}, stale-while-revalidate=3600`)

  return withEdgeCache(event, CACHE_MAX_AGE, () => buildPayload(event, siteId))
})

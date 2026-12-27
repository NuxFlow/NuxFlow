import type { H3Event } from 'h3'
import { and, eq, inArray } from 'drizzle-orm'
import { forms, membershipTiers, siteSettings, sites } from '@nuxflow/db/schema'
import { useDb } from './db'
import { PRIVACY_SETTINGS_KEY, parsePrivacySettings } from '../../shared/lib/privacy-settings'
import { BUSINESS_SETTING_KEY, hasBusinessDetails } from './business'
import { addressLine, parseBusinessInfo } from '@nuxflow/canvas/business'
import { COOKIE_BANNER_KEY, parseCookieBannerSettings } from '../../shared/lib/cookie-banner'
import { CHATBOT_SETTING_KEY, parseChatbotSettings } from '../../shared/lib/chatbot'
import { SIGNUP_SETTING_KEY } from './mailing-list'
import { parseSignupSettings } from '../../shared/lib/signup-prompt'
import { SHOP_ENABLED_KEY } from './shop'
import { settingToBoolean } from './settings'
import { getAnalyticsEngine } from './cf-env'
import { getSiteTurnstile } from './turnstile'
import type { TipTapNode } from '../../shared/lib/render-tiptap'

const h = (level: number, text: string): TipTapNode => ({
  type: 'heading',
  attrs: { level },
  content: [{ type: 'text', text }],
})

const p = (text: string): TipTapNode => ({
  type: 'paragraph',
  content: [{ type: 'text', text }],
})

const ul = (items: string[]): TipTapNode => ({
  type: 'bulletList',
  content: items.map(item => ({
    type: 'listItem',
    content: [p(item)],
  })),
})

/**
 * Generates a structured, editable TipTap privacy policy document tailored to the site's
 * configured data controller details, retention settings, and active CMS features.
 */
export async function generateSitePrivacyPolicy(event: H3Event, siteId: string): Promise<Record<string, unknown>> {
  const db = useDb(event)
  const [site, settingsRows, activeForms, activeTiers] = await Promise.all([
    db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { name: true, domain: true } }),
    db.select({ key: siteSettings.key, value: siteSettings.value }).from(siteSettings).where(and(
      eq(siteSettings.siteId, siteId),
      inArray(siteSettings.key, [
        PRIVACY_SETTINGS_KEY,
        BUSINESS_SETTING_KEY,
        COOKIE_BANNER_KEY,
        CHATBOT_SETTING_KEY,
        SIGNUP_SETTING_KEY,
        SHOP_ENABLED_KEY,
        'integrations.turnstile_site_key',
        'email.provider',
        'ai.provider',
        'appearance.custom_head_html',
        'appearance.custom_body_html',
        'appearance.analytics_head_html',
        'appearance.marketing_head_html',
        'payments.stripe_secret_key',
      ]),
    )),
    db.select({ id: forms.id }).from(forms).where(and(eq(forms.siteId, siteId), eq(forms.status, 'active'))).limit(1),
    db.select({ id: membershipTiers.id }).from(membershipTiers).where(and(eq(membershipTiers.siteId, siteId), eq(membershipTiers.isActive, true))).limit(1),
  ])

  const map = Object.fromEntries(settingsRows.map(r => [r.key, r.value]))
  const privacy = parsePrivacySettings(map[PRIVACY_SETTINGS_KEY])
  const business = parseBusinessInfo(map[BUSINESS_SETTING_KEY])
  const banner = parseCookieBannerSettings(map[COOKIE_BANNER_KEY])
  const chatbot = parseChatbotSettings(map[CHATBOT_SETTING_KEY])
  const signup = parseSignupSettings(map[SIGNUP_SETTING_KEY])

  const siteName = site?.name || site?.domain || 'This website'
  const controller = privacy.controllerName || (hasBusinessDetails(business) ? business.name : '') || siteName
  const contactEmail = privacy.dpoEmail || (hasBusinessDetails(business) ? business.email : '') || '[your privacy contact email]'
  const address = privacy.controllerAddress || (hasBusinessDetails(business) ? addressLine(business) : '')

  const hasCustomCode = Boolean(
    map['appearance.custom_head_html']
    || map['appearance.custom_body_html']
    || map['appearance.analytics_head_html']
    || map['appearance.marketing_head_html'],
  )
  const hasShop = settingToBoolean(map[SHOP_ENABLED_KEY])
  const hasPayments = Boolean(map['payments.stripe_secret_key']) || hasShop || activeTiers.length > 0
  const hasTurnstile = Boolean(map['integrations.turnstile_site_key']) || (await getSiteTurnstile(event))?.fromPlatform === true
  const hasAE = getAnalyticsEngine(event) !== null

  const collectedBullets: string[] = [
    'Account & membership details (name, email address, and optional profile details) if you register or sign in.',
    'Comments you submit on articles or pages (including guest name and email address when commenting without an account).',
  ]
  if (activeForms.length) collectedBullets.push('Information and files you submit through our contact or intake forms.')
  if (hasShop) collectedBullets.push('Order, billing, and delivery details when you purchase products from our shop.')
  if (chatbot.enabled) collectedBullets.push('Questions you type into the website assistant, plus contact details if you choose to leave an enquiry.')
  if (signup.popupEnabled) collectedBullets.push('Your email address (and optional first name) when you subscribe to our mailing list.')

  const thirdParties: string[] = ['Cloudflare (edge hosting, security, and storage infrastructure)']
  if (hasPayments) thirdParties.push('Stripe / configured payment provider (for processing payments securely)')
  if (map['email.provider'] && map['email.provider'] !== 'console') thirdParties.push(`Email delivery provider (${String(map['email.provider'])})`)
  if (signup.brevoListId) thirdParties.push('Brevo (mailing list synchronisation)')
  if (chatbot.enabled) thirdParties.push('AI inference provider (for answering website assistant questions)')
  if (hasTurnstile) thirdParties.push('Cloudflare Turnstile (spam and bot protection on forms)')

  const retentionBullets: string[] = [
    'Security & audit logs: 90 days.',
    'Cookie consent preference records: 400 days.',
    'Unconfirmed bookings, RSVPs, and pending mailing list signups: 7–30 days.',
    'Spam form submissions and spam/trash comments: 30 days.',
  ]
  if (chatbot.enabled) retentionBullets.push('Website assistant chat transcripts: automatically deleted after 30 days.')
  if (privacy.formSubmissionRetentionDays > 0) retentionBullets.push(`Form submissions: retained for ${privacy.formSubmissionRetentionDays} days.`)
  if (privacy.pastBookingRetentionDays > 0) retentionBullets.push(`Past bookings & RSVPs: retained for ${privacy.pastBookingRetentionDays} days.`)
  if (privacy.galleryPickRetentionDays > 0) retentionBullets.push(`Client gallery picks: retained for ${privacy.galleryPickRetentionDays} days.`)
  if (hasShop) retentionBullets.push('Paid order and invoice records: retained as required by applicable tax and accounting laws.')

  const cookieBullets: string[] = [
    'Strictly necessary cookies: used for authentication sessions, password-protected pages, and remembering your cookie choice for six months.',
    'Browser storage: your own device remembers choices you make here, such as light or dark mode, your basket, or a message you closed.',
  ]
  cookieBullets.push('Content from other websites: where a page includes a video, map or widget from another website (such as YouTube or Google Maps), that website may store cookies or similar on your device once it loads. Videos and embeds in our posts load only after you press them.')
  if (hasAE) {
    cookieBullets.push('Visitor statistics: we count page views to improve this website. For each view we record the page, your country, the website or campaign that sent you here, and your type of device and browser. We set no cookies for this, store no IP address, and cannot recognise you on a later visit. You can object at any time: open “Cookie settings” at the bottom of any page and switch “Visitor statistics” off.')
  }
  if (hasCustomCode && banner.codeWaitsForConsent) {
    cookieBullets.push('Optional analytics and marketing scripts: held back until you explicitly consent via the cookie banner (or #cookie-settings in the footer). Global Privacy Control (GPC) browser signals are respected automatically.')
  }
  if (privacy.proxyGoogleFonts) {
    cookieBullets.push('Web fonts: served directly through this website so your IP address is not shared with Google Fonts.')
  }

  const nodes: TipTapNode[] = [
    p(`This Privacy Policy explains how ${controller} collects, uses, and protects your personal data when you visit ${siteName}.`),
    h(2, '1. Data Controller'),
    p(`The data controller responsible for your personal data is ${controller}${address ? ` (${address})` : ''}. For privacy enquiries, contact ${privacy.dpoName ? `${privacy.dpoName} at ` : ''}${contactEmail}.`),
    h(2, '2. Personal Data We Collect'),
    ul(collectedBullets),
    h(2, '3. Cookies, Analytics & Consent'),
    ul(cookieBullets),
    h(2, '4. Third-Party Processors'),
    p('We only share personal data with service providers necessary to operate this website:'),
    ul(thirdParties),
    h(2, '5. Data Retention'),
    ul(retentionBullets),
    h(2, '6. Your Rights Under GDPR'),
    p('Depending on your location (including the EU, EEA, UK, and Switzerland), you have the right to access, rectify, export (data portability), restrict, or erase your personal data, and to withdraw consent at any time without affecting the lawfulness of prior processing.'),
    p(`If you have an account, you can download or delete your data directly from your Account page. For any other request, email ${contactEmail}.`),
    h(2, '7. Complaints'),
    p(`If you are unhappy with how we have handled your personal data, please tell us at ${contactEmail}. We will acknowledge your complaint within 30 days, look into it, and tell you the outcome. You can also complain to your data protection authority: in the UK that is the Information Commissioner’s Office (ico.org.uk/make-a-complaint).`),
  ]

  return { type: 'doc', content: nodes }
}

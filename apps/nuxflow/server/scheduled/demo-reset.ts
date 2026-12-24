import { useDb, type Db } from '../utils/db'
import { getCfBindings, getFallbackEnv } from '../utils/cf-env'
import { deleteR2Prefix } from '../utils/site-deletion'
import {
  sites,
  orders,
  orderLines,
  orderRefunds,
  products,
  productVariants,
  siteSettings,
  users,
  accounts,
  sessions,
  verifications,
  userSiteRoles,
  apiKeys,
  oauthConnections,
  oauthTokens,
  oauthRequests,
  passkeys,
  twoFactors,
  contentTypes,
  contentItems,
  contentRevisions,
  contentDrafts,
  contentPresence,
  canvasTemplates,
  taxonomies,
  taxonomyContentTypes,
  taxonomyTerms,
  contentTaxonomyTerms,
  menus,
  redirects,
  comments,
  media,
  mediaFolders,
  videoAssets,
  forms,
  formSubmissions,
  appointments,
  availabilityBlocks,
  availabilityFeeds,
  galleryPicks,
  chatMessages,
  chatConversations,
  chatChunks,
  chatKnowledge,
  membershipTiers,
  subscriptions,
  themes,
  auditLogs,
  notifications,
  notificationPreferences,
  rateLimits,
  dynamicPlugins,
  dynamicPluginTrust,
  pluginStorage,
  pushSubscriptions,
  visitorPushSubscriptions,
  aiGenerationJobs,
  siteAuthCodes,
  siteSessions,
  siteInvitations,
  siteDomains,
  siteDirectory,
  siteMoves,
  starterInstalls,
  siteUsageDaily,
  crawlerHits,
  outboundLinks,
  notFoundLogs,
  consentLogs,
  emailLog,
  emailMessages,
  mailboxes,
  mailingListSubscribers,
  eventRsvps,
  eventResources,
  classPasses,
  classPassHoldings,
  hostingPlans,
  hostingSubscriptions,
  platformSettings,
} from '@nuxflow/db/schema'
import { ulid } from 'ulid'
import { eq } from 'drizzle-orm'
import { nuxflowPasswordHasher } from '../utils/pw'
import { isDemoMode } from '../utils/demo-mode'
import { ensureMigrations } from '../utils/migrations'
import { createSystemEvent } from '../utils/system-event'
import { reindexContentItems } from '../utils/search'
import {
  DEMO_CONTACT_FORM,
  DEMO_DOMAIN,
  DEMO_EMAIL,
  DEMO_MENU_ITEMS,
  DEMO_NAME,
  DEMO_PASSWORD,
  DEMO_SITE_SETTINGS,
  buildDemoPages,
  buildDemoPosts,
} from '../utils/demo-seed-content'


// Every table, deepest dependents first so FK constraints are respected. Listed in full
// rather than relying on ON DELETE CASCADE from `sites`/`users`, because some tables
// (plans, platform settings, the site directory) belong to no site. A unit test checks
// this covers every table in the schema, so a new table can't be missed.
export const DEMO_WIPE_TABLES = [
  chatMessages,
  chatConversations,
  chatChunks,
  chatKnowledge,
  appointments,
  availabilityBlocks,
  availabilityFeeds,
  galleryPicks,
  contentTaxonomyTerms,
  taxonomyTerms,
  contentRevisions,
  contentDrafts,
  contentPresence,
  canvasTemplates,
  comments,
  formSubmissions,
  subscriptions,
  aiGenerationJobs,
  pushSubscriptions,
  visitorPushSubscriptions,
  siteAuthCodes,
  siteSessions,
  siteInvitations,
  notifications,
  notificationPreferences,
  auditLogs,
  emailMessages,
  mailboxes,
  emailLog,
  mailingListSubscribers,
  productVariants,
  products,
  orderRefunds,
  orderLines,
  orders,
  eventRsvps,
  eventResources,
  classPasses,
  classPassHoldings,
  consentLogs,
  crawlerHits,
  outboundLinks,
  notFoundLogs,
  siteUsageDaily,
  siteDomains,
  siteDirectory,
  siteMoves,
  starterInstalls,
  hostingSubscriptions,
  hostingPlans,
  platformSettings,
  contentItems,
  taxonomyContentTypes,
  contentTypes,
  taxonomies,
  menus,
  redirects,
  forms,
  membershipTiers,
  media,
  mediaFolders,
  videoAssets,
  themes,
  pluginStorage,
  dynamicPluginTrust,
  dynamicPlugins,
  rateLimits,
  siteSettings,
  apiKeys,
  oauthTokens,
  oauthRequests,
  oauthConnections,
  userSiteRoles,
  passkeys,
  twoFactors,
  sessions,
  verifications,
  accounts,
  sites,
  users,
]

async function wipeAllTables(db: Db) {
  for (const table of DEMO_WIPE_TABLES) await db.delete(table)
}

async function seedDemo(db: Db) {
  const siteId = ulid()
  const userId = ulid()
  const pageTypeId = ulid()
  const postTypeId = ulid()

  await db.insert(sites).values({
    id: siteId,
    name: DEMO_NAME,
    domain: DEMO_DOMAIN,
    locale: 'en',
    timezone: 'UTC',
    status: 'active',
    setupCompleted: true,
    isPrimary: true,
  })

  await db.insert(siteSettings).values(
    DEMO_SITE_SETTINGS.map(s => ({ id: ulid(), siteId, key: s.key, value: s.value })),
  )

  const passwordHash = await nuxflowPasswordHasher.hash(DEMO_PASSWORD)
  await db.insert(users).values({
    id: userId,
    name: 'Demo Admin',
    email: DEMO_EMAIL,
    emailVerified: true,
  })
  await db.insert(accounts).values({
    id: ulid(),
    accountId: userId,
    providerId: 'credential',
    // Must match Better Auth's own createLocalAccountIssuer('credential') —
    // sign-in looks accounts up by (issuer, accountId), not providerId.
    issuer: 'local:credential',
    userId,
    password: passwordHash,
  })

  await db.insert(contentTypes).values([
    {
      id: pageTypeId,
      siteId,
      slug: 'page',
      name: 'Pages',
      singularName: 'Page',
      icon: 'i-lucide-file-text',
      isBuiltIn: true,
      hasRevisions: true,
      hasComments: false,
    },
    {
      id: postTypeId,
      siteId,
      slug: 'post',
      name: 'Posts',
      singularName: 'Post',
      icon: 'i-lucide-pencil',
      isBuiltIn: true,
      hasRevisions: true,
      hasComments: true,
    },
  ])

  const now = new Date().toISOString()
  for (const page of buildDemoPages()) {
    await db.insert(contentItems).values({
      id: ulid(),
      siteId,
      typeId: pageTypeId,
      authorId: userId,
      slug: page.slug,
      title: page.title,
      status: 'published',
      visibility: 'public',
      content: page.content,
      seoTitle: page.seoTitle,
      seoDescription: page.seoDescription,
      publishedAt: now,
    })
  }

  const seededPosts = buildDemoPosts().map(post => ({ ...post, id: ulid() }))
  for (const post of seededPosts) {
    await db.insert(contentItems).values({
      id: post.id,
      siteId,
      typeId: postTypeId,
      authorId: userId,
      slug: post.slug,
      title: post.title,
      status: 'published',
      visibility: 'public',
      content: post.content,
      seoTitle: post.seoTitle,
      seoDescription: post.seoDescription,
      publishedAt: now,
    })
  }

  // The insert trigger indexes only the excerpt; the demo pages are searchable by their text.
  const seeded = await db.select({ id: contentItems.id }).from(contentItems).where(eq(contentItems.siteId, siteId))
  await reindexContentItems(db, siteId, seeded.map(r => r.id))

  // Categories and Tags apply to posts only (taxonomy_content_types); pages opt in
  // from Admin → Taxonomies if a site wants them there too.
  const categoryTaxId = ulid()
  const tagTaxId = ulid()
  await db.insert(taxonomies).values([
    { id: categoryTaxId, siteId, slug: 'category', name: 'Categories', isHierarchical: true },
    { id: tagTaxId, siteId, slug: 'tag', name: 'Tags', isHierarchical: false },
  ])
  await db.insert(taxonomyContentTypes).values([
    { taxonomyId: categoryTaxId, contentTypeId: postTypeId },
    { taxonomyId: tagTaxId, contentTypeId: postTypeId },
  ])

  const termIdsBySlug = new Map<string, string>()
  const demoCategories = [
    { slug: 'guides', name: 'Guides' },
    { slug: 'product', name: 'Product' },
    { slug: 'architecture', name: 'Architecture' },
  ]
  const demoTags = [
    { slug: 'demo', name: 'Demo' },
    { slug: 'canvas', name: 'Canvas' },
    { slug: 'cloudflare', name: 'Cloudflare' },
    { slug: 'edge', name: 'Edge' },
  ]
  await db.insert(taxonomyTerms).values([
    ...demoCategories.map((c, idx) => {
      const id = ulid()
      termIdsBySlug.set(`category:${c.slug}`, id)
      return { id, taxonomyId: categoryTaxId, slug: c.slug, name: c.name, sortOrder: idx }
    }),
    ...demoTags.map((t, idx) => {
      const id = ulid()
      termIdsBySlug.set(`tag:${t.slug}`, id)
      return { id, taxonomyId: tagTaxId, slug: t.slug, name: t.name, sortOrder: idx }
    }),
  ])

  const postTermLinks: Array<{ contentItemId: string; termId: string }> = []
  for (const post of seededPosts) {
    const catId = termIdsBySlug.get(`category:${post.categorySlug}`)
    if (catId) postTermLinks.push({ contentItemId: post.id, termId: catId })
    for (const tagSlug of post.tagSlugs) {
      const tagId = termIdsBySlug.get(`tag:${tagSlug}`)
      if (tagId) postTermLinks.push({ contentItemId: post.id, termId: tagId })
    }
  }
  if (postTermLinks.length) await db.insert(contentTaxonomyTerms).values(postTermLinks)

  await db.insert(menus).values({
    id: ulid(),
    siteId,
    name: 'Main menu',
    location: 'header',
    items: DEMO_MENU_ITEMS,
  })

  await db.insert(forms).values({
    id: ulid(),
    siteId,
    name: DEMO_CONTACT_FORM.name,
    slug: DEMO_CONTACT_FORM.slug,
    fields: DEMO_CONTACT_FORM.fields,
    notifications: DEMO_CONTACT_FORM.notifications,
    status: DEMO_CONTACT_FORM.status,
  })

  // `admin`, not `super_admin`: everyone shares this login, and the platform screens
  // (hosting, plans, pools, whole-database export) have no place in a public demo.
  await db.insert(userSiteRoles).values({
    id: ulid(),
    userId,
    siteId,
    role: 'admin',
  })
}

let _demoSeeded = false

// Runs on every * * * * * tick — seeds the DB on first boot only, then does nothing.
export const demoFirstBoot = async () => {
  if (!isDemoMode()) return { skipped: true, reason: 'not a demo instance' }
  if (_demoSeeded) return { skipped: true, reason: 'already seeded' }

  try {
    // Migrations otherwise only run on a web request (00.migrate.ts), so a brand-new demo
    // database would have no tables to seed until someone visits — and that visitor would
    // meet the setup wizard (refused in demo mode, demoBlockReason()).
    if (getFallbackEnv()) await ensureMigrations(createSystemEvent({ env: getFallbackEnv() }))
    const db = useDb()
    const [existing] = await db.select({ id: sites.id }).from(sites).limit(1)
    if (existing) {
      _demoSeeded = true
      return { skipped: true, reason: 'already seeded' }
    }

    await seedDemo(db)
    _demoSeeded = true
    return { seeded: true, reason: 'first boot' }
  }
  catch (err) {
    console.error('[demo-reset] demoFirstBoot failed:', err)
    throw err
  }
}

// The demo Worker has a bucket of its own (wrangler.demo.toml.example), so the nightly
// reset empties all of it — every site row it pointed at was just wiped, and each reseed
// makes a new site id, so nothing would ever clean up yesterday's uploads otherwise.
// A failure is logged, never fatal: the reseed matters more than the leftovers.
async function emptyDemoBucket(): Promise<void> {
  if (!getFallbackEnv()) return
  const { r2 } = getCfBindings(createSystemEvent({ env: getFallbackEnv() }))
  if (!r2) return
  try {
    await deleteR2Prefix(r2, '')
  }
  catch (err) {
    console.error('[demo-reset] emptying the media bucket failed:', err)
  }
}

// Runs on the dedicated 0 3 * * * cron — wipes and reseeds the demo data.
// No internal time check: the cron schedule itself controls when this fires.
export const demoNightlyReset = async () => {
  if (!isDemoMode()) return { skipped: true, reason: 'not a demo instance' }
  _demoSeeded = false

  const db = useDb()
  const now = new Date()

  await wipeAllTables(db)
  await emptyDemoBucket()

  try {
    await seedDemo(db)
  }
  catch (err) {
    console.error('[demo-reset] seedDemo failed after wipe:', err)
    throw err
  }

  return { reset: true, at: now.toISOString() }
}

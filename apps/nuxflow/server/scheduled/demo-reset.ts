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
import { getTemplateBlocks } from '../utils/setup-templates'
import { isDemoMode } from '../utils/demo-mode'
import { ensureMigrations } from '../utils/migrations'
import { createSystemEvent } from '../utils/system-event'
import { reindexContentItems } from '../utils/search'

const DEMO_EMAIL = 'demo@nuxflow.dev'
const DEMO_PASSWORD = 'demo123'
const DEMO_NAME = 'NuxFlow Demo'
const DEMO_DOMAIN = 'demo.nuxflow.dev'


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

  await db.insert(siteSettings).values([
    { id: ulid(), siteId, key: 'email.provider', value: 'console' },
    // The public demo is shown without the built-in site header.
    { id: ulid(), siteId, key: 'frontend.show_header', value: false },
  ])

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

  // Reuse the shared 'landing' template (same hero/features/cta shape, icons, gradient,
  // and colors that server/api/v1/setup/complete.post.ts seeds for a real site) and only
  // override the copy that's genuinely demo-specific: the hero's pitch/CTA label, the
  // features section's label, and the closing CTA's headline/subtext (which points
  // visitors at the shared demo login and mentions the nightly reset).
  type CanvasBlock = { id: string; type: string; props: Record<string, unknown> }
  const templateBlocks = getTemplateBlocks('landing', DEMO_NAME) as CanvasBlock[]

  const blocks = templateBlocks.map((block): CanvasBlock => {
    if (block.type === 'canvas-hero') {
      return {
        ...block,
        props: {
          ...block.props,
          subtext: 'Welcome to the NuxFlow live demo — an open-source edge CMS built on Nuxt 4 and Cloudflare Workers. Explore the admin, edit pages, and see what NuxFlow can do. Resets nightly at 3 AM UTC.',
          ctaLabel: 'Open admin dashboard',
        },
      }
    }
    if (block.type === 'canvas-features') {
      return {
        ...block,
        props: {
          ...block.props,
          sectionLabel: 'Why Choose NuxFlow',
        },
      }
    }
    if (block.type === 'canvas-cta') {
      return {
        ...block,
        props: {
          ...block.props,
          headline: 'Ready to explore?',
          subtext: `Log in to the admin dashboard with  ${DEMO_EMAIL}  /  ${DEMO_PASSWORD}  and start building. Every change you make is real — and resets nightly.`,
        },
      }
    }
    return block
  })

  await db.insert(contentItems).values({
    id: ulid(),
    siteId,
    typeId: pageTypeId,
    authorId: userId,
    slug: 'home',
    title: DEMO_NAME,
    status: 'published',
    visibility: 'public',
    content: { type: 'canvas', blocks },
    seoTitle: 'NuxFlow Demo — Edge-native CMS on Nuxt 4 + Cloudflare',
    seoDescription: 'Live demo of NuxFlow, the open-source visual CMS built on Nuxt 4 and Cloudflare Workers. Resets nightly.',
    publishedAt: new Date().toISOString(),
  })

  await db.insert(contentItems).values({
    id: ulid(),
    siteId,
    typeId: postTypeId,
    authorId: userId,
    slug: 'hello-world',
    title: 'Hello World!',
    status: 'published',
    visibility: 'public',
    content: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'Welcome to the NuxFlow demo blog. This is a seeded example post. You can edit, create, or delete posts from the admin dashboard. Explore the rich text editor, manage media, and see what NuxFlow can do. This entire site resets nightly at 3 AM UTC.',
            },
          ],
        },
      ],
    },
    seoTitle: 'Hello World! — NuxFlow Demo',
    seoDescription: 'An example blog post seeded in the NuxFlow live demo.',
    publishedAt: new Date().toISOString(),
  })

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

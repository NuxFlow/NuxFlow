import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { MENU_ICONS } from './shared/lib/menu-types'

const _dirname = fileURLToPath(new URL('.', import.meta.url))

// API routes never called through inferred `$fetch` return types (external webhooks, MCP,
// better-auth, Super Admin, backup, and import endpoints which always pass explicit response
// generics) — kept out of the generated route types with the non-/api routes for TS2589 headroom.
const UNTYPED_API_ROUTES = [/\/webhooks?\//, /webhook$/, /^\/api\/v1\/mcp$/, /^\/api\/auth\//, /^\/api\/v1\/admin\//, /^\/api\/v1\/backup\//, /^\/api\/v1\/import\//, /^\/api\/v1\/analytics\//, /^\/api\/v1\/push\//]

// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  compatibilityDate: '2026-08-27',

  // NUXFLOW_NUXT5_PREVIEW=1 builds with Nuxt 5's defaults switched on, for CI's
  // "Nuxt 5 preview" job — so new incompatibilities show up as each 4.x release lands
  // rather than all at once on upgrade day. Server files already carry explicit `h3` /
  // `nitropack/runtime` imports, while `nitroAutoImports: true` stays on until the
  // Nitro v3 move itself (Nitro v2's typed `$fetch` route generation depends on it).
  // Never set it for a real deploy.
  ...(process.env.NUXFLOW_NUXT5_PREVIEW
    ? { future: { compatibilityVersion: 5 as const }, experimental: { nitroAutoImports: true } }
    : {}),

  css: ['~/assets/css/main.css'],

  app: {
    head: {
      meta: [
        { name: 'apple-mobile-web-app-capable', content: 'yes' },
      ],
      link: [
        { rel: 'manifest', href: '/manifest.webmanifest' },
      ],
    },
  },

  modules: [
    '@nuxt/ui',
    '@nuxtjs/turnstile',
  ],

  // Deliberately NOT using @nuxt/image: confirmed via its own provider contract
  // (getImage(src, {modifiers, baseURL}) has no access to the live request/event) that
  // its provider system has no way to resolve a per-request origin, only a single
  // baseURL fixed at build/runtimeConfig time — fundamentally incompatible with
  // NuxFlow's multi-tenant model, where many sites on many different custom domains are
  // served by one Worker (see 02.multi-site.ts). Cloudflare Image Transformations'
  // /cdn-cgi/image/... URL format is simple enough to build directly against the
  // current request's own origin instead — see packages/canvas/src/blocks/NuxImage.vue. A throwaway
  // spike (installed @nuxt/image, set provider:'cloudflare', ran a real `nuxt build`)
  // did confirm the module itself builds cleanly on the cloudflare-module preset — its
  // default 'ipx' provider/optimizer is the one documented to break here, pulling in
  // `sharp`, whose native bindings don't exist in the Workers runtime (nuxt/image#1210
  // and others) — so that risk was real but not what ruled the module out.

  ssr: true,

  nitro: {
    // Local dev runs exclusively through `wrangler dev` (see apps/nuxflow/package.json),
    // which always performs a production-mode build — so this preset applies uniformly,
    // unlike the old NODE_ENV-conditional split that existed when `nuxt dev` was also
    // a supported dev path.
    preset: 'cloudflare-module',
    // Wraps the preset's own entry to add named WorkerEntrypoint exports — the capability
    // host and network gateway dynamic plugins are given (see server/cloudflare-entry.ts).
    entry: resolve(_dirname, 'server/cloudflare-entry.ts'),
    experimental: {
      tasks: true,
      // WebAssembly imported as `?module` (automatic share images: satori + resvg).
      wasm: true,
    },
    // Passkeys (@better-auth/passkey → @simplewebauthn → @peculiar/x509) use tsyringe,
    // which needs the Reflect.metadata polyfill loaded before any of that code runs. It has
    // to be an output intro: an `import 'reflect-metadata'` at the top of
    // server/cloudflare-entry.ts is too late — Nitro's bundle runs its own code ahead of the
    // entry, and the Worker fails to start. Nitro v3 (Rolldown) needs its equivalent.
    // Every route in Nitro's generated list makes each typed `$fetch` URL check more expensive,
    // and TypeScript gives up past a limit (TS2589 on every call). Only /api is called through
    // `$fetch`: feeds, sitemaps and /_nuxflow routes are visited or linked to, so they stay
    // out of the types to leave room for the routes that are.
    hooks: {
      'types:extend'(types) {
        types.routes = Object.fromEntries(Object.entries(types.routes).filter(([route]) => route.startsWith('/api/') && !UNTYPED_API_ROUTES.some(re => re.test(route))))
      },
    },
    rollupConfig: {
      output: {
        intro: 'import "reflect-metadata";',
      },
    },
    // @better-auth/core ships optional OpenTelemetry instrumentation that imports
    // @opentelemetry/api. That package is not installed and the cloudflare-module preset
    // bundles everything (no externals), so we stub it out here.
    alias: {
      '@opentelemetry/api': resolve(_dirname, 'server/stubs/opentelemetry-api.mjs'),
    },
    scheduledTasks: {
      // Minute-precision only: publish-scheduled publishes due posts; demo-reset seeds an empty DB on first boot.
      '* * * * *': ['publish-scheduled', 'demo-reset'],
      // Every 5 minutes: release lapsed shop holds, re-embed changed search/chatbot pages.
      '*/5 * * * *': ['shop-holds', 'chatbot-index', 'search-index-rebuild'],
      // Staggered hourly groups so each group gets its own 1,000 D1-query budget.
      '0 * * * *': ['event-bookings', 'appointment-reminders', 'reconcile-stuck-videos'],
      '15 * * * *': ['availability-sync', 'appointment-busy-sync', 'custom-domain-check'],
      '30 * * * *': ['video-usage', 'plan-usage-alerts', 'pool-directory-sync'],
      '45 * * * *': ['outbound-link-check'],
      // Staggered nightly groups (2:00 / 3:00 / 3:30 / 4:00 UTC) so heavy tasks never share a 1,000-query or 128 MB RAM budget.
      '0 2 * * *': ['usage-snapshot'],
      '0 3 * * *': ['prune-old-data', 'demo-nightly-reset'],
      '30 3 * * *': ['scheduled-backups'],
      '0 4 * * *': ['stale-content-scan', 'prune-ended-sites', 'empty-trash'],
    },
    serverAssets: [
      { baseName: 'migrations', dir: resolve(_dirname, '../../packages/db/migrations'), pattern: '*.sql' },
      // The user guide, which the admin AI helper answers "how do I…" questions from
      // (server/utils/assistant-guide.ts). Only that one file, not the whole docs folder.
      { baseName: 'docs', dir: resolve(_dirname, '../../docs'), pattern: 'user-guide.md' },
    ],
  },

  // Bundle every icon the app references into the client instead of fetching it from the
  // Iconify API at runtime (the default for edge presets). Scanning finds `i-lucide-*` /
  // `i-simple-icons-*` names in source; the collections are devDependencies, only the
  // icons actually used ship. Anything the scan can't see (e.g. a name built at runtime)
  // still falls back to the remote server bundle.
  icon: {
    // The scan only reads .vue/.md files, so icons named in data are listed here: menu item
    // icons come from the saved menu, and must ship with the site rather than load remotely.
    clientBundle: { scan: true, icons: MENU_ICONS.map(name => `lucide:${name}`) },
  },

  ui: {
    // Restores Nuxt UI's built-in semantic slots (secondary/success/info/warning/error),
    // which a prior literal-color-name list here had silently dropped project-wide —
    // only 'primary'/'neutral' are structurally required and survive an override.
    theme: {
      colors: ['secondary', 'success', 'info', 'warning', 'error'],
    },
  },

  // Store color-mode preference in a cookie so SSR renders the correct theme,
  // preventing the dark/light hydration mismatch on initial page load.
  colorMode: {
    preference: 'system',
    fallback: 'light',
    storageKey: 'nuxt-color-mode',
  },


  runtimeConfig: {
    betterAuthSecret: '',
    googleClientId: '',
    googleClientSecret: '',
    githubClientId: '',
    githubClientSecret: '',
    cloudflareImagesToken: '',
    cloudflareAccountId: '',
    // Analytics Engine dataset behind the AE binding (wrangler.toml) — Admin → Analytics
    // queries it by name. Change both together.
    analyticsDataset: 'nuxflow_analytics',
    // Which release this Worker runs — set by the release scripts (scripts/release/) with
    // `wrangler deploy --var NUXT_BUILD_COMMIT:… --var NUXT_BUILD_RELEASE:…`, shown on
    // Super Admin → Platform. Private, not `public`: public config is sent to every
    // visitor, and the exact commit tells an attacker which fixes a deployment lacks.
    buildCommit: '',
    // Starter sites catalog (server/utils/starters/catalog.ts): NUXT_STARTERS_CATALOG_URL
    // ('' or 'off' = built-in starters only) and the ML-DSA-87 public key it's signed with,
    // NUXT_STARTERS_PUBLIC_KEY. Both default to the NuxFlow project's own catalog.
    startersCatalogUrl: 'https://starters.nuxflow.dev/catalog.json',
    startersPublicKey: '',
    buildRelease: '',
    // NUXT_POOL_ID — set only on a hosting platform's member pools (a Worker + D1 holding
    // some of its sites); unset on every ordinary install. See server/utils/control-plane.ts.
    poolId: '',
    cloudflareStreamToken: '',
    cloudflareImagesDeliveryUrl: '',
    // Cloudflare R2 media storage — env-var fallback for resolveSetting(); requires the
    // MEDIA_BUCKET binding in wrangler.toml plus this public base URL (a custom domain or
    // the bucket's r2.dev subdomain — R2 buckets are private by default).
    r2PublicUrl: '',
    // AI providers — env-var fallback for resolveSetting(); the admin Settings → AI UI
    // writes real per-site overrides to the DB (ai.provider / ai.*_api_key / etc.) on
    // top of these, same DB-first-env-fallback pattern as every other subsystem here.
    aiProvider: '',
    openaiApiKey: '',
    anthropicApiKey: '',
    geminiApiKey: '',
    deepseekApiKey: '',
    ollamaUrl: '',
    ollamaModel: '',
    emailProvider: 'console',
    emailFromAddress: '',
    resendApiKey: '',
    brevoApiKey: '',
    zeptoApiKey: '',
    // Payments plugin
    stripeSecretKey: '',
    stripeWebhookSecret: '',
    lsApiKey: '',
    lsStoreId: '',
    lsWebhookSecret: '',
    paddleApiKey: '',
    paddleVendorId: '',
    paddleWebhookSecret: '',
    isDemo: false,
    // Data retention — configurable via env vars; sensible defaults for most deployments
    auditLogRetentionDays: 90,   // NUXT_AUDIT_LOG_RETENTION_DAYS
    revisionRetentionCount: 20,  // NUXT_REVISION_RETENTION_COUNT
    staleContentDays: 180,       // NUXT_STALE_CONTENT_DAYS — server/scheduled/stale-content-scan.ts
    // NUXT_INBOUND_EMAIL_DOMAIN — optional shared receiving domain for sites whose own
    // domain isn't a zone in this Cloudflare account (server/utils/inbound-email.ts).
    inboundEmailDomain: '',
    // NUXT_HOSTING_SITES_DOMAIN — on a hosting platform (Super Admin → Platform), the domain
    // customer sites are created under, e.g. nuxflow.site → cafe.nuxflow.site
    // (server/utils/hosting-billing.ts). Their email goes out from this domain too.
    hostingSitesDomain: '',
    public: {
      siteUrl: '',
      // NUXT_PUBLIC_ACCOUNTS_URL — the dedicated sign-in origin (e.g.
      // https://accounts.example.com). Every password, passkey and account-wide action
      // happens there and nowhere else; each site's own domain gets a site-scoped login
      // handed over from it (server/utils/site-auth.ts). Required once a deployment
      // hosts more than one site; a single-site install may leave it empty and sign in
      // on its own domain. See docs/installation.md.
      accountsUrl: '',
      cloudflareImagesDeliveryUrl: '',
    },
  },

  typescript: {
    strict: true,
    typeCheck: false, // run separately with `nuxt typecheck`
  },

  // No SEO module: nuxt-seo-utils was removed because its site config (name, URL, X
  // handle) is fixed at build time — on this multi-tenant Worker it stamped NuxFlow's own
  // `@nuxflow` twitter:site, "NuxFlow" og:site_name, and the build-time URL as og:url onto
  // every tenant's pages. Per-site SEO defaults now come from the site's own settings via
  // GET /api/public/site (app.vue, layouts/default.vue, PublicContentPage).

  vite: {
    optimizeDeps: {
      include: [
        '@tiptap/vue-3',
        '@tiptap/starter-kit',
        '@tiptap/extension-placeholder',
        '@tiptap/extension-highlight',
        '@tiptap/extension-table',
      ],
    },
  },
})

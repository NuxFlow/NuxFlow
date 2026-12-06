import { ulid } from 'ulid'

export const DEMO_EMAIL = 'demo@nuxflow.dev'
export const DEMO_PASSWORD = 'demo123'
export const DEMO_NAME = 'NuxFlow Demo'
export const DEMO_DOMAIN = 'demo.nuxflow.dev'

const DEMO_FAVICON_DATA_URI =
  'data:image/svg+xml;utf8,'
  + encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#0B0B12"/><g fill="#818CF8"><polygon points="20.6,5 27,5 25.5,8.8 19.1,8.8"/><polygon points="8.4,9.8 17.8,9.8 16.3,13.6 6.8,13.6"/><polygon points="18.7,9.8 25.1,9.8 23.6,13.6 17.2,13.6"/><polygon points="6.5,14.5 12.9,14.5 11.4,18.3 5,18.3"/><polygon points="13.8,14.5 23.2,14.5 21.7,18.3 12.3,18.3"/><polygon points="4.6,19.3 11,19.3 9.5,23.1 3.1,23.1"/></g></svg>',
  )

const DEMO_CUSTOM_HEAD_HTML = [
  '<link rel="preconnect" href="https://fonts.googleapis.com">',
  '<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>',
  '<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,600;12..96,700;12..96,800&family=Inter:wght@400;500;600;700&display=swap">',
  '<style>',
  ':root{--nfd-indigo:#4f46e5;--nfd-indigo-dark:#4338ca;--nfd-obsidian:#0b0b12;--nfd-surface:#f8fafc;--nfd-ink:#111111;--nfd-muted:#475569;--nfd-line:rgba(11,11,18,.09);}',
  'body{font-family:Inter,system-ui,-apple-system,sans-serif;color:var(--nfd-ink);font-variant-numeric:tabular-nums;}',
  '.nux-blocks h1,.nux-blocks h2,.nux-blocks h3{font-family:"Bricolage Grotesque",Inter,sans-serif;letter-spacing:-0.025em;}',
  'header.glass{background:rgba(255,255,255,.92)!important;border-bottom:1px solid var(--nfd-line)!important;}',
  'header.glass>div>a:first-child>span{display:inline-flex;align-items:center;gap:10px;font-family:"Bricolage Grotesque",Inter,sans-serif;font-weight:800;}',
  'header.glass>div>a:first-child>span::before{content:"";display:inline-block;width:26px;height:26px;border-radius:6px;background:var(--nfd-obsidian) url("' + DEMO_FAVICON_DATA_URI + '") center/contain no-repeat;}',
  '.demo-hero{background:var(--nfd-obsidian);color:#fff;width:100vw;margin-left:calc(50% - 50vw);padding:clamp(4.5rem,8vw,7rem) 1.5rem 0;text-align:center;}',
  '.demo-hero-inner{max-width:960px;margin:0 auto;}',
  '.demo-hero h1{font-size:clamp(2.85rem,6.5vw,5rem);line-height:.98;font-weight:800;color:#fff;max-width:16ch;margin:0 auto 1.25rem;}',
  '.demo-hero-inner>p,.demo-hero-sub{font-size:1.0625rem;line-height:1.6;color:rgba(255,255,255,.78);max-width:52ch;margin:0 auto 2rem;}',
  '.demo-hero-inner>a,.demo-hero-cta{display:inline-flex;align-items:center;justify-content:center;background:var(--nfd-indigo);color:#fff!important;font-size:.9375rem;font-weight:600;padding:.875rem 1.75rem;border-radius:8px;text-decoration:none;transition:background-color 180ms cubic-bezier(.22,1,.36,1),transform 180ms cubic-bezier(.22,1,.36,1);}',
  '.demo-hero-inner>a:hover,.demo-hero-cta:hover{background:var(--nfd-indigo-dark);transform:translateY(-1px);}',
  '.demo-hero-stage{max-width:1040px;margin:3rem auto 0;border-radius:14px 14px 0 0;overflow:hidden;border:1px solid rgba(255,255,255,.14);border-bottom:none;background:#141624;}',
  '.demo-hero-stage svg{display:block;width:100%;height:auto;}',
  '.demo-section{padding:clamp(4rem,7vw,5.5rem) 1.5rem;background:#fff;}',
  '.demo-section-tint{padding:clamp(4rem,7vw,5.5rem) 1.5rem;background:var(--nfd-surface);border-top:1px solid var(--nfd-line);border-bottom:1px solid var(--nfd-line);}',
  '.demo-container{max-width:1100px;margin:0 auto;}',
  '.demo-section h2,.demo-section-tint h2{font-size:clamp(1.75rem,3vw,2.25rem);font-weight:800;margin:0 0 1rem;max-width:24ch;}',
  '.demo-lead{font-size:1.0625rem;line-height:1.65;color:var(--nfd-muted);max-width:58ch;margin:0 0 2.5rem;}',
  '.demo-grid-3{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:2.25rem 2rem;}',
  '.demo-item{border-top:1px solid var(--nfd-line);padding-top:1.25rem;}',
  '.demo-item h3{font-size:1.0625rem;font-weight:700;margin:0 0 .5rem;}',
  '.demo-item p{font-size:.9375rem;line-height:1.6;color:var(--nfd-muted);margin:0;}',
  '.demo-page-head{padding:4.5rem 1.5rem 3rem;background:var(--nfd-surface);border-bottom:1px solid var(--nfd-line);}',
  '.demo-page-head h1{font-size:clamp(2.25rem,5vw,3.5rem);font-weight:800;line-height:1.05;margin:0 0 1rem;max-width:20ch;}',
  '.demo-page-head p{font-size:1.0625rem;color:var(--nfd-muted);max-width:58ch;margin:0;}',
  '.demo-notice{background:#eef2ff;border:1px solid rgba(79,70,229,.18);border-left:4px solid var(--nfd-indigo);border-radius:10px;padding:1.25rem 1.5rem;margin-bottom:2.75rem;}',
  '.demo-notice h3{font-size:1.0625rem;font-weight:700;color:var(--nfd-ink);margin:0 0 .45rem;}',
  '.demo-notice p{font-size:.9375rem;line-height:1.6;color:#334155;margin:0 0 .5rem;}',
  '.demo-notice p:last-child{margin-bottom:0;}',
  '@media (max-width:820px){.demo-grid-3{grid-template-columns:1fr;}}',
  '@media (prefers-reduced-motion:reduce){*,*::before,*::after{transition-duration:.01ms!important;}}',
  '</style>',
].join('')

const HERO_STAGE_SVG = `<svg viewBox="0 0 1200 560" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="NuxFlow Canvas workspace preview">
  <rect width="1200" height="560" fill="#141624"/>
  <rect x="0" y="0" width="1200" height="44" fill="#1B1F33"/>
  <circle cx="28" cy="22" r="5" fill="#475569"/>
  <circle cx="46" cy="22" r="5" fill="#475569"/>
  <circle cx="64" cy="22" r="5" fill="#475569"/>
  <rect x="420" y="12" width="360" height="20" rx="6" fill="#0B0B12"/>
  <rect x="28" y="68" width="210" height="464" rx="10" fill="#1B1F33"/>
  <rect x="46" y="90" width="174" height="28" rx="6" fill="#4F46E5"/>
  <rect x="46" y="134" width="174" height="16" rx="4" fill="#2A304C"/>
  <rect x="46" y="162" width="142" height="16" rx="4" fill="#2A304C"/>
  <rect x="46" y="190" width="160" height="16" rx="4" fill="#2A304C"/>
  <rect x="46" y="218" width="128" height="16" rx="4" fill="#2A304C"/>
  <rect x="260" y="68" width="676" height="464" rx="10" fill="#FFFFFF"/>
  <rect x="288" y="96" width="620" height="190" rx="10" fill="#0B0B12"/>
  <rect x="380" y="136" width="436" height="28" rx="6" fill="#FFFFFF"/>
  <rect x="440" y="178" width="316" height="14" rx="4" fill="#94A3B8"/>
  <rect x="530" y="214" width="136" height="36" rx="8" fill="#4F46E5"/>
  <rect x="288" y="310" width="194" height="196" rx="10" fill="#F8FAFC" stroke="#E2E8F0"/>
  <rect x="501" y="310" width="194" height="196" rx="10" fill="#F8FAFC" stroke="#E2E8F0"/>
  <rect x="714" y="310" width="194" height="196" rx="10" fill="#F8FAFC" stroke="#E2E8F0"/>
  <rect x="308" y="332" width="36" height="36" rx="8" fill="#EEF2FF"/>
  <rect x="521" y="332" width="36" height="36" rx="8" fill="#EEF2FF"/>
  <rect x="734" y="332" width="36" height="36" rx="8" fill="#EEF2FF"/>
  <rect x="308" y="384" width="140" height="14" rx="4" fill="#0F172A"/>
  <rect x="521" y="384" width="140" height="14" rx="4" fill="#0F172A"/>
  <rect x="734" y="384" width="140" height="14" rx="4" fill="#0F172A"/>
  <rect x="958" y="68" width="214" height="464" rx="10" fill="#1B1F33"/>
  <rect x="976" y="90" width="178" height="22" rx="4" fill="#2A304C"/>
  <rect x="976" y="130" width="178" height="44" rx="6" fill="#0B0B12"/>
  <rect x="976" y="190" width="178" height="44" rx="6" fill="#0B0B12"/>
  <rect x="976" y="250" width="178" height="44" rx="6" fill="#0B0B12"/>
  <rect x="976" y="316" width="84" height="32" rx="6" fill="#818CF8"/>
  <rect x="1070" y="316" width="84" height="32" rx="6" fill="#2A304C"/>
</svg>`

export const DEMO_SITE_SETTINGS: Array<{ key: string; value: unknown }> = [
  { key: 'email.provider', value: 'console' },
  { key: 'theme.primary_color', value: '#4f46e5' },
  { key: 'theme.dark_mode', value: 'light' },
  { key: 'theme.font_sans', value: 'Inter' },
  { key: 'theme.font_heading', value: 'Bricolage Grotesque' },
  { key: 'frontend.show_header', value: true },
  { key: 'frontend.show_sticky_header', value: true },
  { key: 'frontend.show_search', value: true },
  { key: 'frontend.show_color_toggle', value: false },
  { key: 'appearance.favicon_url', value: DEMO_FAVICON_DATA_URI },
  { key: 'appearance.custom_head_html', value: DEMO_CUSTOM_HEAD_HTML },
]

export const DEMO_MENU_ITEMS = [
  { id: 'nav-features', label: 'Features', url: '/features', type: 'url', target: '_self', children: [] },
  { id: 'nav-blog', label: 'Blog', url: '/blog', type: 'url', target: '_self', children: [] },
  { id: 'nav-contact', label: 'Contact', url: '/contact', type: 'url', target: '_self', children: [] },
  { id: 'nav-admin', label: 'Admin', url: '/admin', type: 'url', target: '_self', children: [] },
]

export const DEMO_CONTACT_FORM = {
  name: 'Contact Form',
  slug: 'contact',
  status: 'active' as const,
  fields: [
    { id: 'name', name: 'name', type: 'text' as const, label: 'Your Name', required: true, placeholder: 'Jane Doe' },
    { id: 'email', name: 'email', type: 'email' as const, label: 'Email Address', required: true, placeholder: 'jane@example.com' },
    { id: 'message', name: 'message', type: 'textarea' as const, label: 'Message', required: true, placeholder: 'Try submitting a message in the demo' },
  ],
  notifications: { enabled: false },
}

const DEMO_FOOTER_BLOCK = {
  id: ulid(),
  type: 'canvas-footer',
  props: {
    logoText: DEMO_NAME,
    logoIcon: 'i-lucide-layers',
    description: `Open-source edge CMS running on Cloudflare Workers. Resets nightly at 3 AM UTC (${DEMO_EMAIL} / ${DEMO_PASSWORD}).`,
    col1Title: 'Explore',
    col1Links: JSON.stringify([
      { label: 'Features', url: '/features' },
      { label: 'Blog', url: '/blog' },
      { label: 'Contact', url: '/contact' },
    ]),
    col2Title: 'Admin & Project',
    col2Links: JSON.stringify([
      { label: 'Dashboard', url: '/admin' },
      { label: 'Pages', url: '/admin/content?type=page' },
      { label: 'Forms', url: '/admin/forms' },
      { label: 'GitHub', url: 'https://github.com/NuxFlow/NuxFlow' },
    ]),
    copyrightText: '© 2026 NuxFlow Live Demo.',
    bgColor: '#0b0b12',
    textColor: '#94a3b8',
    padding: { top: 56, right: 24, bottom: 48, left: 24, unit: 'px' },
  },
}

export function buildDemoPages() {
  return [
    {
      slug: 'home',
      title: DEMO_NAME,
      seoTitle: 'NuxFlow Demo: Edge-native CMS on Nuxt 4 + Cloudflare',
      seoDescription: 'Live demo of NuxFlow, the open-source visual CMS built on Nuxt 4 and Cloudflare Workers. Resets nightly.',
      content: {
        type: 'canvas',
        blocks: [
          {
            id: ulid(),
            type: 'html-block/html',
            props: {
              html: `<section class="demo-hero">
  <div class="demo-hero-inner">
    <h1>Edit pages live on the Cloudflare edge.</h1>
    <p class="demo-hero-sub">Sign in with ${DEMO_EMAIL} and password ${DEMO_PASSWORD} to test the Canvas builder, forms, shop, and AI tools. Resets nightly at 3 AM UTC.</p>
    <a href="/admin" class="demo-hero-cta">Open admin dashboard</a>
  </div>
  <div class="demo-hero-stage">${HERO_STAGE_SVG}</div>
</section>`,
            },
          },
          {
            id: ulid(),
            type: 'html-block/html',
            props: {
              html: `<section class="demo-section">
  <div class="demo-container">
    <div class="demo-notice">
      <h3>About this public demo (restricted mode)</h3>
      <p>NuxFlow includes the full CMS, online shop, bookings, AI tools, email, dynamic plugins, and multi-site hosting platform. Nothing shown on nuxflow.dev is missing from the software.</p>
      <p>Because every visitor shares one admin login (${DEMO_EMAIL} / ${DEMO_PASSWORD}), certain actions are switched off in this public demo to prevent abuse and protect our domain: AI generation and chatbots, outbound email and newsletters, live Stripe checkout, plugin and theme ZIP uploads, account or password changes, outgoing webhooks, full backups/restores, and Super Admin platform screens.</p>
      <p>You can freely create and edit pages in the Canvas builder, write blog posts, manage taxonomies, test forms, customise themes, and run search. Everything resets nightly at 3 AM UTC.</p>
    </div>
    <h2>Everything built into one edge Worker.</h2>
    <p class="demo-lead">Every feature below is live in this demo. Open the admin dashboard to create pages, customise themes, inspect form submissions, or test the block editor.</p>
    <div class="demo-grid-3">
      <div class="demo-item">
        <h3>Visual Canvas builder</h3>
        <p>Compose responsive pages with 30+ blocks, drag-and-drop reordering, and live typography controls.</p>
      </div>
      <div class="demo-item">
        <h3>Commerce and bookings</h3>
        <p>Sell physical or digital products, manage memberships, and take 1-on-1 appointments or class passes.</p>
      </div>
      <div class="demo-item">
        <h3>Smart forms and inbox</h3>
        <p>Build multi-step conditional forms with file uploads and signatures, routed directly to your team inbox.</p>
      </div>
    </div>
  </div>
</section>`,
            },
          },
          {
            id: ulid(),
            type: 'canvas-cta',
            props: {
              headline: 'Ready to try the editor?',
              subtext: `Log in with ${DEMO_EMAIL} / ${DEMO_PASSWORD}. Every change you make is real and resets nightly at 3 AM UTC.`,
              btnLabel: 'Sign in to Admin',
              btnUrl: '/admin',
              bgColor: '#0b0b12',
              textColor: '#ffffff',
              btnColor: '#4f46e5',
              padding: { top: 64, right: 24, bottom: 64, left: 24, unit: 'px' },
            },
          },
          DEMO_FOOTER_BLOCK,
        ],
      },
    },
    {
      slug: 'features',
      title: 'Features',
      seoTitle: 'Features | NuxFlow Demo',
      seoDescription: 'Explore the built-in CMS modules available in the NuxFlow live demo.',
      content: {
        type: 'canvas',
        blocks: [
          {
            id: ulid(),
            type: 'html-block/html',
            props: {
              html: `<section class="demo-page-head">
  <div class="demo-container">
    <h1>Built-in modules to explore.</h1>
    <p>Everything in NuxFlow runs natively on Cloudflare Workers, D1, R2, and KV.</p>
  </div>
</section>
<section class="demo-section">
  <div class="demo-container demo-grid-3">
    <div class="demo-item">
      <h3>Pages and Canvas blocks</h3>
      <p>Edit this very page in Admin → Pages using structured blocks, custom HTML, and visual spacing.</p>
    </div>
    <div class="demo-item">
      <h3>Blog and taxonomies</h3>
      <p>Write rich TipTap articles, organise them with hierarchical categories and tags, and publish RSS feeds.</p>
    </div>
    <div class="demo-item">
      <h3>Galleries and EXIF</h3>
      <p>Create masonry or row galleries with lightbox viewing, focal points, and password-protected client picks.</p>
    </div>
    <div class="demo-item">
      <h3>Forms and submissions</h3>
      <p>Visit the Contact page to submit a test entry, then view it inside Admin → Forms.</p>
    </div>
    <div class="demo-item">
      <h3>Full-text FTS5 search</h3>
      <p>Use the header search to query published pages and posts backed by SQLite FTS5 triggers.</p>
    </div>
    <div class="demo-item">
      <h3>Portable ZIP backups</h3>
      <p>Export pages, menus, forms, and settings in one portable archive from Administration → Import & backup.</p>
    </div>
  </div>
</section>`,
            },
          },
          DEMO_FOOTER_BLOCK,
        ],
      },
    },
    {
      slug: 'contact',
      title: 'Contact',
      seoTitle: 'Contact | NuxFlow Demo',
      seoDescription: 'Test a live NuxFlow dynamic form submission.',
      content: {
        type: 'canvas',
        blocks: [
          {
            id: ulid(),
            type: 'html-block/html',
            props: {
              html: `<section class="demo-page-head">
  <div class="demo-container">
    <h1>Test the form builder.</h1>
    <p>Submit this form to see how NuxFlow records entries in Admin → Forms.</p>
  </div>
</section>`,
            },
          },
          {
            id: ulid(),
            type: 'dynamic-form/form',
            props: {
              formSlug: 'contact',
              title: '',
              description: '',
              submitLabel: 'Send message',
              bgColor: '#ffffff',
              padding: { top: 48, right: 24, bottom: 72, left: 24, unit: 'px' },
            },
          },
          DEMO_FOOTER_BLOCK,
        ],
      },
    },
  ]
}

export function buildDemoPosts() {
  const makeDoc = (lead: string, heading: string, body: string) => ({
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: lead }] },
      { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: heading }] },
      { type: 'paragraph', content: [{ type: 'text', text: body }] },
    ],
  })

  return [
    {
      slug: 'hello-world',
      title: 'Welcome to the NuxFlow Live Demo',
      seoTitle: 'Welcome to the NuxFlow Live Demo',
      seoDescription: 'How to explore and test the NuxFlow live demo before the nightly reset.',
      categorySlug: 'guides',
      tagSlugs: ['demo', 'edge'],
      content: makeDoc(
        `Welcome to the NuxFlow demo blog. Sign in at /admin with ${DEMO_EMAIL} and password ${DEMO_PASSWORD} to edit posts, create pages, or test forms.`,
        'Nightly resets',
        'Every change you make in the demo is real and immediately visible. Every night at 3 AM UTC, the database and bucket reset cleanly back to this starting state.',
      ),
    },
    {
      slug: 'visual-canvas-and-blocks',
      title: 'Building Pages with the Visual Canvas Editor',
      seoTitle: 'Building Pages with the Visual Canvas Editor',
      seoDescription: 'Compose responsive landing pages using structured Canvas blocks.',
      categorySlug: 'product',
      tagSlugs: ['canvas', 'demo'],
      content: makeDoc(
        'NuxFlow includes 30+ structured Canvas blocks for heroes, galleries, pricing tables, booking calendars, and multi-step forms.',
        'Zero build step required',
        'Adjust typography, primary colors, and block order directly from the admin panel, with changes cached at the Cloudflare edge.',
      ),
    },
    {
      slug: 'built-for-the-cloudflare-edge',
      title: 'Built from the Ground Up for Cloudflare Workers and D1',
      seoTitle: 'Built from the Ground Up for Cloudflare Workers and D1',
      seoDescription: 'Why NuxFlow runs natively on Workers, D1, R2, and KV.',
      categorySlug: 'architecture',
      tagSlugs: ['cloudflare', 'edge'],
      content: makeDoc(
        'NuxFlow runs natively on Cloudflare Workers with D1 for relational storage, R2 for media, and KV for fast edge caching.',
        'Simple to deploy and back up',
        'A single site runs on one Worker and one D1 database, with optional read replication and member pools when scaling into a multi-tenant platform.',
      ),
    },
  ]
}

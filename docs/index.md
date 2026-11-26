# NuxFlow Documentation

Welcome to the official NuxFlow documentation. Whether you are a developer setting up the platform or a content creator managing a site, you'll find everything you need here.

## 🚀 Getting Started

If you are new to NuxFlow, start with these guides:

- **[Installation Guide](./installation.md)**: How to set up NuxFlow locally and deploy to Cloudflare.
- **[After-installation checklist](./installation.md#5-after-installation-checklist)**: The settings every new site should have: file storage, email, domain, search, and more. Start here if your site is already running.
- **[User Guide](./user-guide.md)**: Learn how to manage content, media, and site settings.
- **[Starter Sites](./starter-sites.md)**: Start a site from a ready-made design, switch an existing site to another one, and make and publish your own starter sites.
- **[Photography & Portfolio Guide](./photography.md)**: Build a photography portfolio with the Gallery block, lightbox, EXIF display, focal point editor, and image sitemap.
- **[Video & Vlogging Guide](./video.md)**: Publish video content with Cloudflare Stream (self-hosted, ad-free, membership-gateable) or embed from YouTube and Vimeo — and understand when to choose each.
- **[Email](./email.md)**: Receive mail at addresses like contact@ in an admin inbox, post drafts by email, and get security and system alerts — built on Cloudflare Email Routing and Email Sending.
- **[Payments & Memberships Setup](./payments-setup.md)**: Connect Stripe, Lemon Squeezy or Paddle, sell memberships, and take paid event bookings.
- **[Shop Guide](./shop.md)**: Sell physical products and digital downloads, with variants, stock, delivery, Stripe Tax, orders and refunds.
- **[Multi-Site Hosting](./multi-site.md)**: Run several sites from one install, or sell sites with plans, limits and billing.
- **[Release Rings](./release-rings.md)**: Optional, for operators with several deployments. Send new code to your own sites first and to customers two days later, with two commands.
- **[Member Pools](./pools.md)**: Optional, for hosting platforms. Spread sites over several Workers and databases, keep a client's sites apart, and move a site between them from Super Admin.
- **[Development Guide](./development.md)**: Work on NuxFlow itself, change the database schema, write tests, and build themes.
- **[External Plugin Development](./plugins.md)**: Build, deploy, and publish dynamic plugins using the NuxFlow CLI and Cloudflare Dynamic Workers.
- **[Model Context Protocol (MCP)](./mcp.md)**: Connect AI coding assistants and agents (like Claude Desktop) to manage your site's content securely.
- **[Roadmap](./roadmap.md)**: Planned features and the preparatory groundwork already in place for them.
- **[Security](./security.md)**: Algorithms, design decisions, and infrastructure properties that protect user data — Argon2id hashing, AES-GCM encryption, plugin code signing, and Cloudflare edge isolation.

## 🛠 Features at a Glance

- **Edge-First**: Built for Cloudflare Workers for maximum performance.
- **Modern Stack**: Powered by Nuxt 4, Vue 3, and Tailwind CSS.
- **Block-Based Editor**: Create rich content without coding.
- **Canvas Page Builder**: Visual drag-and-drop layout editor built into core, with nestable blocks (Columns, Container), saved sections, global blocks, reusable templates, per-device visibility, undo/redo, and AI page generation.
- **Admin Command Palette**: Press `Cmd+K` (`Ctrl+K`) anywhere in the admin to jump to pages, posts, media, forms, products, or settings.
- **Visual Customizer**: No-code style editor with a live site preview — change fonts, colours, backgrounds, spacing density, content width, and corner shapes without touching CSS. Site logo and custom `<head>`/`<body>` code injection are also available from Settings → Appearance.
- **Forms**: A built-in contact form plus a form builder (dates, choices, file uploads, signatures, steps, and questions that only show when they apply), all spam-protected, with a submissions inbox for every form.
- **Content Types & Custom Fields**: Your own kinds of content (properties, treatments, team members) with their own fields — prices, numbers, choices, links — shown on each page and used to filter and sort listings.
- **Mailing List**: A polite signup popup (and an inline Signup box block) that collects email addresses with double opt-in, an optional incentive, CSV export and Brevo sync.
- **Email Inbox**: Receive email at contact@, leads@ or any address on your domain, triaged by AI and answered from the admin — plus post-by-email drafts and security alerts.
- **Payments & Memberships**: Subscription tiers and content gating via Stripe, Lemon Squeezy, or Paddle.
- **Shop**: Products with options and stock, digital downloads, a basket and Stripe Checkout with delivery and tax, click and collect, receipts, and one Orders page for everything the site sells. Off until you turn it on.
- **Events & Class Booking**: Repeating classes, a weekly timetable, RSVPs and waitlists, paid bookings and blocks of sessions through Stripe, and a form (a waiver or questionnaire) to fill in when booking, with no visitor account needed.
- **Appointments**: One-to-one bookings from your own working hours: visitors pick a free time, pay by card or confirm by email, and get reminders and a calendar file.
- **Holiday Lets**: An availability calendar per property, kept in step with Airbnb and Booking.com through their calendar links.
- **Local Business**: Opening hours with "Open now", your address and map, a food menu, Google reviews, and the business details search engines show.
- **Hot-Loading Plugins**: Install and activate dynamic plugins at runtime without redeploying — they run as isolated Cloudflare Workers spawned on demand.
- **Photography Ready**: Responsive image Gallery block with full-screen lightbox, EXIF metadata display, live focal-point crop preview, client proofing (clients heart their favourites and send their picks), and a dedicated Google Image Sitemap at `/sitemap-images.xml`.
- **Video & Vlogging Ready**: Canvas Video block embeds YouTube (including Shorts), Vimeo (including unlisted videos), and Cloudflare Stream. Resumable uploads of films up to 30 GB, private videos on password and members-only pages, cookie-free players, and a Google Video Sitemap at `/sitemap-video.xml`.
- **Podcasting**: A podcast feed for Apple Podcasts and Spotify, and an audio player that keeps playing as visitors move between pages.
- **Multi-Site**: Manage multiple sites from a single installation.
- **Privacy-Friendly Analytics**: Page views, live 5-minute counts, top pages, entry pages, referrers, UTM campaigns, countries, browsers, and devices in your site's time zone on Cloudflare Analytics Engine — no cookies, no consent banner, no third-party script, with click-to-filter and CSV export.
- **SEO & GEO Built In**: Sitemaps, structured data, hreflang, wildcard redirects (with automatic redirects when a page is renamed), a 404 log with broken-link auditing, IndexNow, a fuller SEO audit, social card previews, and AI-crawler controls, plus `llms.txt` and Markdown versions of every page for AI assistants.
- **Scheduled Backups & Importers**: Automatic nightly/weekly backups to R2 with retention and history, plus importers for WordPress, Ghost, Medium/Substack, Markdown, and CSV.
- **Outgoing Webhooks & MCP**: Connect Zapier, Make, n8n, or custom receivers to 12 site events via signed webhooks, and manage content, media, taxonomies, revisions, and translations through the built-in MCP server.
- **AI-Powered**: Writing assistance, SEO/readability scoring, AI page & site generation, image generation, semantic search, and automatic spam filtering — works out of the box via Cloudflare Workers AI, or bring your own OpenAI/Anthropic/Gemini/DeepSeek/Ollama key.

## 🤝 Community & Support

- **GitHub Repository**: [Report issues or contribute code](https://github.com/NuxFlow/NuxFlow)
- **License**: NuxFlow is open-source software licensed under the MIT License.

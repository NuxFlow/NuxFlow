# NuxFlow Documentation

Welcome to the official NuxFlow documentation. Whether you are setting up your first site, running a multi-site hosting platform, or building plugins, you'll find everything you need here.

## 🚀 Getting Started

- **[Installation Guide](./installation.md)**: Set up NuxFlow locally and deploy to Cloudflare Workers, D1, and R2.
- **[After-installation checklist](./installation.md#5-after-installation-checklist)**: Essential post-install settings: file storage, email, domain, search, and more.
- **[User Guide](./user-guide.md)**: Manage pages, posts, media, forms, bookings, and site settings.
- **[Starter Sites](./starter-sites.md)**: Start from a ready-made design, switch starters, or build and publish your own.

## 🎨 Content, Media & Commerce

- **[Photography & Portfolio Guide](./photography.md)**: Gallery block, lightbox, EXIF display, focal-point editor, and image sitemap.
- **[Video & Vlogging Guide](./video.md)**: Self-hosted video with Cloudflare Stream or embeds from YouTube and Vimeo.
- **[Email](./email.md)**: Team inbox, post-by-email drafts, and transactional email via Cloudflare Email Routing and Sending.
- **[Payments & Memberships Setup](./payments-setup.md)**: Connect Stripe, Lemon Squeezy, or Paddle for memberships and paid events.
- **[Shop Guide](./shop.md)**: Physical products, digital downloads, variants, stock, shipping, Stripe Tax, and orders.

## 🌐 Multi-Site & Hosting Platform

- **[Multi-Site Hosting](./multi-site.md)**: Run multiple independent sites from one Worker, central sign-in, domains, and roles.
- **[Hosting Platform](./hosting-platform.md)**: Sell hosted sites with Stripe billing, custom domains, **CMS module entitlements**, **resource limits**, AI credits, and usage tracking.
- **[Member Pools](./pools.md)**: Scale across multiple Workers and D1 databases and move sites between pools.
- **[Release Rings](./release-rings.md)**: Roll out updates to canary sites first and customer deployments later.

## 🛠 Developer & Operations

- **[REST API Reference](./api.md)**: Public and authenticated H3 endpoints.
- **[Development Guide](./development.md)**: Architecture, Drizzle migrations, testing, and theming.
- **[External Plugin Development](./plugins.md)**: Build, sign, and deploy dynamic Worker plugins with the NuxFlow CLI.
- **[Model Context Protocol (MCP)](./mcp.md)**: Connect AI assistants to manage content, media, and translations.
- **[Security](./security.md)**: Argon2id hashing, AES-GCM encryption, post-quantum ML-DSA-87 plugin signing, CSRF, and edge isolation.

---

## 🛠 Features at a Glance

- **Edge-First**: Built for Cloudflare Workers, D1, R2, and KV.
- **Modern Stack**: Powered by Nuxt 4, Vue 3, `@nuxt/ui` v4, and Tailwind CSS.
- **Canvas Page Builder**: Visual drag-and-drop layout editor with nestable blocks, saved sections, global blocks, templates, and AI page generation.
- **Admin Command Palette**: Press `Cmd+K` (`Ctrl+K`) anywhere in the admin to jump to pages, media, forms, products, or settings.
- **Forms, Inbox & Mailing List**: Multi-step/conditional form builder, team email inbox, and double opt-in newsletter sign-ups.
- **Commerce, Bookings & Memberships**: Full online shop, repeating events with class passes, 1-on-1 appointments, and tiered memberships.
- **Hot-Loading Plugins**: Install and run signed dynamic plugins in isolated Cloudflare Workers without redeploying.
- **AI-Powered**: Writing assistance, SEO/readability scoring, page & site generation, image generation, semantic search, and site chatbot.
- **Privacy-Friendly Analytics & SEO**: Cookie-free analytics, sitemaps, structured data, redirects, 404 log, `llms.txt`, and Markdown page alternates.

## 🤝 Community & Support

- **GitHub Repository**: [Report issues or contribute code](https://github.com/NuxFlow/NuxFlow)
- **License**: NuxFlow is open-source software licensed under the MIT License.

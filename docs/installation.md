# Installation Guide

NuxFlow runs on Cloudflare Workers with **Cloudflare D1** as the database. D1 is SQLite at the edge — no separate account, no credentials to manage, everything lives inside your Cloudflare account.

## Quick Start

The fastest way to get a new NuxFlow site running is the scaffolder — it handles cloning, dependency installation, secret generation, and `.env` setup in one step:

```bash
pnpm create nuxflow-app@beta
```

> Also works with `npm create nuxflow-app@beta` or `pnpm dlx create-nuxflow-app@beta`.
>
> The `@beta` tag is required while NuxFlow is in pre-release. It will be dropped once a stable `1.0` is published.


The scaffolder clones the project, installs dependencies, and creates `wrangler.toml` and a local `.env` with a generated secret. It does **not** create anything on Cloudflare. To go live, run this from the project folder:

```bash
pnpm nuxflow:install
```

It logs you in to Cloudflare, creates the database, the KV namespace and the file storage bucket, fills in `wrangler.toml`, creates the sign-in secret, deploys, and prints the link to your setup wizard. See [The quick way](#the-quick-way-one-command) for details, or follow [2. Cloudflare Deployment](#2-cloudflare-deployment) step by step. The sections below cover every step in detail if you'd rather set things up by hand or want to contribute to NuxFlow itself.

> [!IMPORTANT]
> **A site that loads isn't necessarily set up properly.** NuxFlow is designed to start working even when some pieces are missing. For example, without file storage it refuses image and file uploads until R2 or Cloudflare Images is connected, and without an email provider it quietly doesn't send emails. Once your site is up, work through the **[After-installation checklist](#5-after-installation-checklist)** at the end of this guide. It takes about 15 minutes.

---

## Prerequisites

Install the following tools before you begin:

- **Node.js** 22.22 or higher
- **pnpm** 9 or higher — `npm install -g pnpm`
- **Wrangler** v4 (Cloudflare CLI). It's already a project dependency, so after `pnpm install` you can run it as `pnpm exec wrangler …` from `apps/nuxflow`. This guide writes commands as plain `wrangler …`: either install it globally (`pnpm add -g wrangler`) or put `pnpm exec` in front.
- A **Cloudflare Workers Paid plan** ($5/month minimum) — NuxFlow requires this to run at all, not just for optional features like dynamic plugins. The Free plan's CPU time limit is too tight for a full Nuxt SSR CMS.

---

## 1. Local Development

### Clone the Repository

```bash
git clone https://github.com/NuxFlow/NuxFlow.git
cd NuxFlow
pnpm install
```

### Copy Wrangler Configuration

NuxFlow uses Wrangler for local development and edge deployment. Copy the example wrangler config file inside the app folder:

```bash
cp apps/nuxflow/wrangler.toml.example apps/nuxflow/wrangler.toml
```

### Create a Local `.env`

The local dev server needs an auth secret, which `wrangler dev` reads from `apps/nuxflow/.env`:

```bash
cp apps/nuxflow/.env.example apps/nuxflow/.env
```

Replace the `NUXT_BETTER_AUTH_SECRET` placeholder with a random value of at least 32 characters, for example the output of:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

> [!NOTE]
> **`.env` is only for local development.** Nothing in it is uploaded when you deploy, and the build doesn't need it. Your live site gets its secret from Cloudflare instead ([Step 6](#step-6-add-the-auth-secret)). Use a **different** secret there.

### Start the Dev Server

`wrangler dev` creates a local D1 database (and local KV and R2) automatically, so there's nothing to create on Cloudflare for local development.

Start the dev server from the `apps/nuxflow` directory:

```bash
cd apps/nuxflow
wrangler dev
```

`pnpm dev` from the repository root does the same thing — `wrangler dev` is the only supported local development workflow; there is no separate `nuxt dev` path.

Each start builds the Nuxt app first (a minute or two), because the `[build]` command in `wrangler.toml` runs every time. To pick up source code changes, stop the server and start it again.

Database migrations run automatically on the first request. Visit `http://localhost:8787/setup` to complete the onboarding wizard. Once setup is complete, you can access your admin dashboard at `http://localhost:8787/admin`.

> [!NOTE]
> **How migrations work:** NuxFlow bundles all database migration files into the deployed Worker. On the very first request after a fresh install or an upgrade, any migrations that have not yet been applied are executed automatically. A `_nuxflow_migrations` table in your database tracks which files have already run, so no migration is ever applied twice. You never need to run a migration command manually.
>
> A database created by a NuxFlow beta from before November 2026 can't be upgraded, because the migration history was squashed before the first release. Download each site's backup (**Administration → Import & backup → Backup**, with **Include passwords and API keys** ticked), create a fresh D1 database, and restore the backups onto it (tick **Passwords & API keys** and **Tied to the original site** under the restore's settings).

---

## 2. Cloudflare Deployment

NuxFlow deploys as a **Cloudflare Worker** using the `cloudflare-module` Nitro preset. The `wrangler.toml` in `apps/nuxflow` is pre-configured with D1 as the default database.

> [!IMPORTANT]
> **Before deploying, make sure you have:**
> 1. **Installed dependencies:** if you skipped the local development steps, run `pnpm install` from the repository root first.
> 2. **`apps/nuxflow/wrangler.toml`:** if you skipped local development, create it with `cp apps/nuxflow/wrangler.toml.example apps/nuxflow/wrangler.toml`.
> 3. **A Workers Paid plan** ($5/month minimum) on the Cloudflare account you're deploying to — see [Prerequisites](#prerequisites). Argon2id password hashing (~150-175ms per hash) and normal Nuxt SSR rendering both need more CPU time than the Free plan's 10ms budget allows.
>
> You do **not** need a `.env` file to deploy. Only the local dev server reads it; the live site's secret is added in [Step 6](#step-6-add-the-auth-secret).

Run every command in this section from the `apps/nuxflow` directory.

### The quick way: one command

From the repository root:

```bash
pnpm nuxflow:install
```

This does Steps 1 to 6 for you:

1. Logs you in to Cloudflare if needed (a browser window opens), and asks which account to use if you have several.
2. Asks what to call your Worker (press Enter for `nuxflow`). The database, KV namespace and bucket are named after it: `nuxflow`, `nuxflow-plugin-kv`, `nuxflow-media`.
3. Shows its plan, including anything that already exists and will be reused, and waits for you to type `yes`.
4. Creates the D1 database, KV namespace and R2 bucket, and writes their IDs into `apps/nuxflow/wrangler.toml` (made from `wrangler.toml.example` if you don't have one). The file's explanatory comments stay. It also switches on Workers AI and visitor analytics, which need nothing created.
5. Creates the sign-in secret (only if the Worker doesn't have one, so it never replaces yours) and deploys.
6. Prints `https://<your-worker>.<your-subdomain>.workers.dev/setup`. Open it straight away and finish [Step 7](#step-7-run-the-setup-wizard).

Options: `--name <name>` skips the question, `--location weur` (or `eeur`, `apac`, `oc`, `wnam`, `enam`) says roughly where D1 keeps your data, `--jurisdiction eu` [stores your data in the EU](#storing-your-data-in-the-eu), `--dry-run` shows the plan without creating anything, and `--yes` accepts the defaults without asking.

It's safe to run again. If something fails part-way, fix it and rerun: whatever was created is found and reused. Once `wrangler.toml` is filled in, rerunning it just deploys, which is also how you deploy updates (`git pull`, `pnpm install`, `pnpm nuxflow:install`).

Things it can't do for you, because they need a decision or a domain: the Workers Paid plan itself, switching on R2 once in a brand-new account (Cloudflare dashboard → **R2 Object Storage**), [a custom domain](#step-8-add-a-custom-domain), email sending, and the optional extras under [4. Additional Configuration](#4-additional-configuration). Your dashboard's "Finish setting up your site" list reminds you of these.

#### Storing your data in the EU

`pnpm nuxflow:install --jurisdiction eu` creates the database, the KV namespace and the file bucket in Cloudflare's EU jurisdiction, so everything in them is stored in the EU. **Decide this before you install**: Cloudflare only lets you choose it when they're created.

Creating them by hand instead? Add `--jurisdiction eu` to each `wrangler d1 create`, `wrangler kv namespace create` and `wrangler r2 bucket create`, add `jurisdiction = "eu"` under `bucket_name` in `wrangler.toml`, and set `NUXT_DATA_JURISDICTION = "eu"` under `[vars]`. That last one only makes Super Admin show an **EU** tag; it moves nothing by itself.

It covers what's stored, not everything that happens: Cloudflare still answers visitors from wherever they are and caches public pages near them, and text you send to an AI model, an email provider or Stripe goes to them. Smart search's index, visitor statistics and Stream videos aren't covered either.

> [!NOTE]
> This is for running NuxFlow on your own account. Running a hosting platform with pools and release rings starts from an install like this one, then uses `pnpm pool:create` and the `ring:*` commands: see [multi-site.md](multi-site.md) and [pools.md](pools.md).

The rest of this section does the same thing by hand.

### Step 1: Log In to Cloudflare

```bash
wrangler login
```

This opens a browser window to authenticate your Cloudflare account.

### Step 2: Create the D1 Database

```bash
cd apps/nuxflow
wrangler d1 create nuxflow
```

Wrangler prints a `database_id`. If it offers to add the binding to your config for you, you can accept, but check the result matches the block below: the binding name must be `"DB"`. Open `apps/nuxflow/wrangler.toml` and paste it into the `[[d1_databases]]` block:

```toml
[[d1_databases]]
binding = "DB"
database_name = "nuxflow"
database_id = "YOUR_DATABASE_ID_HERE"
```

### Step 3: Create the KV Namespace

NuxFlow uses a Cloudflare KV namespace to store dynamic plugin bundles and active theme stylesheets. You **must** create these before deploying.

Run these two commands from the `apps/nuxflow` directory (the first creates your production namespace, the second creates a local preview namespace):

```bash
wrangler kv namespace create PLUGIN_KV
wrangler kv namespace create PLUGIN_KV --preview
```

Wrangler will print a snippet for each command containing an `id` value. Copy and paste these into the `[[kv_namespaces]]` block in `apps/nuxflow/wrangler.toml`:

```toml
[[kv_namespaces]]
binding = "PLUGIN_KV"
id = "YOUR_KV_ID_FROM_FIRST_COMMAND"
preview_id = "YOUR_PREVIEW_ID_FROM_SECOND_COMMAND"
```

### Step 4: Create the R2 Bucket for Media

`wrangler.toml` already declares an R2 bucket for uploaded images and files, and a deploy fails if that bucket doesn't exist yet. Create it once:

```bash
wrangler r2 bucket create nuxflow-media
```

There's nothing else to configure. Uploads are stored in the bucket and served from your site at `/_nuxflow/media/...`. See [Media Storage](#media-storage) for alternatives.

### Step 5: Build and Deploy

```bash
pnpm run deploy
```

This builds the app and uploads it to Cloudflare in one step, so you don't need a separate build command. The `[build]` section in `wrangler.toml` tells Wrangler to compile the Nuxt app first.

Wrangler prints your Worker's address, e.g. `https://nuxflow.<your-subdomain>.workers.dev`. **Don't open it yet.** It has no auth secret until the next step.

Database migrations run automatically on the first request. There is nothing else to run.

### Step 6: Add the Auth Secret

Generate a new random secret. Don't reuse the one in your local `.env`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Store it on Cloudflare. Wrangler asks you to paste the value, so it never ends up in your shell history:

```bash
wrangler secret put NUXT_BETTER_AUTH_SECRET
```

Keep a copy in your password manager. This secret signs every login and encrypts the API keys you save in Settings, so changing it later signs everyone out and makes those saved keys unreadable (see [checklist item 4](#-4-keep-your-auth-secret-safe-and-never-change-it)).

Secrets take effect immediately and stay in place across future deploys, so you only set this once. You can also manage secrets in the Cloudflare dashboard under **Workers & Pages → nuxflow → Settings → Variables and Secrets**.

> [!NOTE]
> **Where each kind of value lives:** secrets (like this one) are stored on Cloudflare with `wrangler secret put` or in the dashboard. Non-secret settings (bindings, `[vars]`) go in `wrangler.toml`. `.env` is only read by the local dev server and is never deployed.
>
> D1 does not require any secrets. The database connection is handled automatically through the `DB` binding declared in `wrangler.toml`.

### Step 7: Run the Setup Wizard

Open `https://<your-worker-address>/setup` **straight away** and complete the wizard. On a fresh install, whoever finishes it first becomes the site's owner and super admin, and the address is public, so don't leave a new deploy sitting un-set-up.

After that, your admin dashboard is at `/admin`.

### Step 8: Add a Custom Domain

By default Cloudflare assigns a `*.workers.dev` subdomain. To use your own domain:

1. Open **Workers & Pages → nuxflow → Settings → Domains & Routes**
2. Click **Add** → **Custom Domain**
3. Enter your domain or subdomain (e.g. `cms.yourdomain.com`)
4. Cloudflare creates the DNS record and provisions a TLS certificate automatically

Your domain must be on Cloudflare's nameservers for this to work. If it is not, use a **Route** instead and point the DNS record manually.

This is right for a **single** site. Before you add a sign-in domain (`accounts.…`) or more sites under the same domain, switch to the wildcard Routes setup in [Multi-site → Pointing a domain at the Worker](./multi-site.md#pointing-a-domain-at-the-worker): several Custom Domains under one domain cause intermittent, unlogged `403` errors.

Also declare the domain in `wrangler.toml`. Otherwise every later deploy warns that the dashboard and your config disagree, and offers to remove the domain:

```toml
[[routes]]
pattern = "cms.yourdomain.com"
custom_domain = true
```

Then sign in to the admin **on the new domain**. With a single site, NuxFlow notices the new address and updates the site's stored domain, so links in emails, feeds, and sitemaps use it.

Finally, in the Cloudflare dashboard for the domain, open **Caching → Configuration** and set **Browser Cache TTL** to **Respect Existing Headers**. NuxFlow already tells browsers how long to keep each file: scripts and styles for a year, and pages not at all, so an edit shows on a visitor's next page load. The default setting (4 hours) can make Cloudflare tell browsers to keep pages longer, so returning visitors may keep seeing an old version of a page for up to 4 hours after you change it.

### Step 9: Verify Cron Triggers

NuxFlow runs scheduled jobs for timed publishing, nightly cleanup and usage totals, booking reminders and more. The triggers are defined in `wrangler.toml`:

```toml
[triggers]
crons = ["* * * * *", "*/5 * * * *", "0 * * * *", "15 * * * *", "30 * * * *", "0 2 * * *", "0 3 * * *", "30 3 * * *", "0 4 * * *"]
```

- Every minute (`* * * * *`): publish scheduled content (and seed demo mode on first boot if enabled).
- Every 5 minutes (`*/5 * * * *`): release lapsed shop basket holds, and update the semantic search and chatbot indexes after content changes.
- Staggered hourly (`0 * * * *`, `15 * * * *`, `30 * * * *`): release expired event booking places and send event/1-on-1 appointment reminders; reconcile stuck video uploads; sync holiday-let availability calendars and check customer custom domains; count video minutes watched, check hosting plan limits, and sync member-pool routing.
- Staggered nightly (`0 2 * * *`, `0 3 * * *`, `30 3 * * *`, `0 4 * * *` UTC): record daily site usage snapshots; prune old audit logs and revisions; run scheduled site backups; flag stale content and prune ended hosting sites past their retention window.

After deploying, confirm all nine are active in **Workers & Pages → nuxflow → Settings → Triggers → Cron Triggers**.

To test the scheduled handler locally (run from `apps/nuxflow`):

```bash
wrangler dev --test-scheduled
```

Then call `http://localhost:8787/__scheduled` to trigger it manually.

> [!TIP]
> Your site is live. Before you start adding content, go through the **[After-installation checklist](#5-after-installation-checklist)**.

---

## 3. Automated Deploys via GitHub

Connecting NuxFlow to GitHub lets Cloudflare rebuild and redeploy your site automatically every time you push. This section explains the recommended setup and the exact settings to enter in the Cloudflare dashboard.

### Fork the Repository First

Rather than connecting Cloudflare directly to the `NuxFlow/NuxFlow` repository, we strongly recommend creating your own fork on GitHub first.

Deploying from a fork means you control when upstream updates are pulled in, so a new NuxFlow release never lands on your live site without your review. It also gives you a place to add site-specific customisations and to run a staging environment — for example, a second Cloudflare Worker connected to the same fork's `staging` branch — before changes reach production.

To fork:

1. Go to [github.com/NuxFlow/NuxFlow](https://github.com/NuxFlow/NuxFlow) and click **Fork**
2. Clone your fork and use it as the basis for your deployment

### Commit Your `wrangler.toml` to the Fork

Cloudflare's build reads `apps/nuxflow/wrangler.toml` from your repository, but the NuxFlow repo ignores that file (it holds each installation's own IDs). In your fork, remove the `apps/nuxflow/wrangler.toml` line from `.gitignore` and commit your filled-in copy, with the D1, KV, and R2 settings from [Cloudflare Deployment](#2-cloudflare-deployment). Those IDs aren't secrets. Never put secrets in this file; they stay in Cloudflare (see [Step 6](#step-6-add-the-auth-secret)).

Do the one-time Cloudflare setup from [Cloudflare Deployment](#2-cloudflare-deployment) first (Steps 1–7, deploying once by hand), then connect Git for later deploys.

### Connect Your Fork to Cloudflare

1. Open **Workers & Pages → nuxflow → Settings → Build**
2. Under **Git repository**, click **Connect to Git**
3. Authorise Cloudflare to access your GitHub account and select your fork
4. Choose the branch to deploy (typically `main`)

### Build Settings

Enter the following values in the **Build configuration** section:

| Setting | Value |
|---|---|
| **Root directory** | `apps/nuxflow` |
| **Build command** | `pnpm install && NODE_OPTIONS=--max-old-space-size=4096 pnpm turbo build --filter @nuxflow/app` |
| **Deploy command** | `pnpm --filter @nuxflow/app run deploy` |

The root directory tells Cloudflare where to find `wrangler.toml` for the deploy step. The build command still runs from the repository root regardless of this setting, which is why the Turbo filter works correctly.

The `NODE_OPTIONS` prefix increases the Node.js heap limit to 4 GB. Cloudflare's build environment defaults to roughly 2 GB, which is not enough for Nitro's bundling phase in a monorepo.

### Environment Variables

**None are needed for the build.** NuxFlow reads all its settings and secrets when the site runs, not when it's built. The secrets you added with `wrangler secret put` stay on the Worker across every automated deploy, so leave **Settings → Build → Environment variables** empty.

> [!NOTE]
> Don't copy secrets into the build environment variables "just in case". They aren't used there, and it's one more place a secret can leak from.
>
> After saving the build configuration, push a commit to your connected branch to trigger the first automated build. Subsequent pushes to that branch will deploy automatically.

---

## 4. Additional Configuration

All `wrangler secret put` commands in this section must be run from the `apps/nuxflow` directory.

### AI Discoverability (GEO / LLMO)

NuxFlow ships several AI-discoverability features out of the box — no configuration required:

| Endpoint | What it does |
|---|---|
| `/llms.txt`, `/llms-full.txt` | Markdown index (and full text) of your site for ChatGPT, Claude, Perplexity, and other assistants |
| `/<page>.md` or `Accept: text/markdown` | A clean Markdown version of any page, for AI agents |
| `/sitemap.xml`, `/sitemap-images.xml`, `/sitemap-video.xml` | Indexable pages with `lastmod`, hreflang alternates, and each page's images and videos |
| `/robots.txt` | Generated from Admin → SEO, including a `Content-Signal` line |
| `/atom.xml` | Atom 1.0 feed (alongside RSS 2.0 at `/feed.xml`) with author and image metadata |
| JSON-LD | `BlogPosting` / `Event` / `WebPage`, `FAQPage`, `BreadcrumbList`, `Organization`, and `WebSite` |

**To control AI crawler access**, go to **Admin → SEO → AI & crawlers** after deploying. Choose between allowing all AI crawlers, blocking AI *training* while still allowing AI search and answers (recommended), or blocking every AI crawler. No redeploy is needed.

**Cloudflare-side settings to check:** in the Cloudflare dashboard, **AI Crawl Control → Block AI bots** and **Managed robots.txt** act before requests reach NuxFlow, for every site on that zone. Turn them off if they contradict your choice in Admin → SEO. Once your custom domain works, you can also set `workers_dev = false` and `preview_urls = false` in `wrangler.toml` so the site isn't also served (duplicated) at its `workers.dev` address. NuxFlow already marks that address `noindex`.

### Media Storage

**The recommended setup is one command.** Create an R2 bucket once — `wrangler r2 bucket create nuxflow-media` — and keep the `[[r2_buckets]]` block that `wrangler.toml.example` already includes. That's it: uploads go to R2 and are served from your site's own address at `/_nuxflow/media/...`. There's no public bucket access to enable and nothing to fill in under Settings → Media. The setup wizard's last step shows **"File storage: R2 bucket connected"** when this is in place. (`wrangler dev` simulates R2 locally, so no real bucket is needed for development.)

**File storage is required for images and files.** Without that binding, and without Cloudflare Images set up below, every upload is refused: the media library, AI images, theme bundles with images, starter sites, the WordPress import's images, restoring a backup with media, shop downloads and form attachments. NuxFlow never stores files inside the database: it would fill a database capped at 10 GB (and far dearer per GB than R2), and put every image inside the page HTML. The admin dashboard, media library, Settings → Media, the setup checklist and Super Admin → Database all say so when storage is missing. Images pasted into the editor are uploaded to the media library too, never embedded in the post.

NuxFlow uses one provider at a time, in this order: **Cloudflare Images → Cloudflare R2**. The first one that's set up wins; with neither, uploads are refused. Settings → Media's status card always shows which one is in use.

NuxFlow is built for Cloudflare, so storage is Cloudflare-only: R2 or Cloudflare Images. Earlier pre-release builds also offered S3-compatible storage and Bunny.net; they were removed before release. Moving from another platform doesn't need them — the WordPress import copies every file into your storage.

### Cloudflare Images

Cloudflare Images provides optimised media hosting with automatic resizing and CDN delivery.

#### Option A — Admin UI (recommended, no redeploy required)

1. Enable **Cloudflare Images** in your Cloudflare dashboard.
2. Go to **Admin → Settings → Media** in NuxFlow.
3. Enter your **Cloudflare Account ID** (right-hand sidebar on any Cloudflare dashboard page).
4. Create an **Images API Token**: Cloudflare dashboard → **My Profile → API Tokens → Create Token → Custom Token** → add permission **Account → Cloudflare Images → Edit**. Copy the token.
5. Paste the token into the **Images API Token** field, enter the **Image Delivery URL** (found in the Cloudflare Images dashboard under **Overview**), and click **Save**.

Credentials are encrypted at rest and take effect immediately.

#### Option B — Environment variables

```bash
wrangler secret put NUXT_CLOUDFLARE_IMAGES_TOKEN
wrangler secret put NUXT_CLOUDFLARE_ACCOUNT_ID
```

Also set `NUXT_CLOUDFLARE_IMAGES_DELIVERY_URL` if using image resizing variants.

### Cloudflare R2 (native binding — recommended)

R2 is Cloudflare's own object storage: zero egress fees, no third-party account, and **no API keys or access credentials to manage at all**.

1. Create the bucket:
   ```bash
   wrangler r2 bucket create nuxflow-media
   ```
2. Make sure `apps/nuxflow/wrangler.toml` has the `[[r2_buckets]]` block (it's enabled in `wrangler.toml.example`) and deploy:
   ```toml
   [[r2_buckets]]
   binding = "MEDIA_BUCKET"
   bucket_name = "nuxflow-media"
   ```

That's all. Files are served from your own site at `/_nuxflow/media/...`, which works on every domain of a multi-site install and survives a domain change. Feeds, sitemaps, and social-share tags automatically get the full `https://…` address.

#### Optional: serve files straight from R2

Serving through your site costs one Worker request per file (browser-cached for a year for normal uploads, so repeat visits don't re-request). If you'd rather have browsers fetch directly from R2, enable public access on the bucket — **R2 → nuxflow-media → Settings → Public access**, either the free `pub-<hash>.r2.dev` subdomain or a custom domain like `media.yourdomain.com` — and paste that URL into **Admin → Settings → Media → Cloudflare R2 → Public URL (optional)** (or set `NUXT_R2_PUBLIC_URL`).

That field is easy to confuse with two others on the same page:
- It is **not** the "Images Delivery URL" in the Cloudflare Images card — that's a different product.
- It is **not** the R2 *S3 API endpoint* (`https://<account-id>.r2.cloudflarestorage.com/...`). That endpoint needs signed requests for every read, so a browser loading an `<img>` from it is rejected.

Files uploaded before you set a public URL keep their `/_nuxflow/media/...` address, which keeps working.

### Cloudflare Stream

Cloudflare Stream provides high-performance video hosting, encoding, and adaptive-bitrate streaming. When configured, NuxFlow enables a dedicated **Videos** tab in the media library where users can upload and manage videos directly from the browser via resumable chunked uploads (TUS protocol).

#### Option A — Admin UI (recommended, no redeploy required)

Once your site is deployed, configure Stream credentials directly from the admin dashboard:

1. Log in to your site and go to **Admin → Settings → Media**.
2. Enter your **Cloudflare Account ID** — visible in the right-hand sidebar of any page in the Cloudflare dashboard.
3. Create a **Stream API Token**:
   - Go to [dash.cloudflare.com](https://dash.cloudflare.com) → **My Profile → API Tokens → Create Token**
   - Choose **Create Custom Token**
   - Under **Permissions**, add: **Account → Cloudflare Stream → Edit**
   - Click **Continue to summary → Create Token** and copy the token
4. Paste the token into the **Stream API Token** field and click **Save**.

Credentials saved here are encrypted at rest (AES-GCM) and take effect immediately — no redeployment required.

#### Option B — Environment variables (for automated / CI deployments)

If you prefer to manage credentials outside the admin UI, set them as Wrangler secrets from the `apps/nuxflow` directory:

```bash
wrangler secret put NUXT_CLOUDFLARE_ACCOUNT_ID
wrangler secret put NUXT_CLOUDFLARE_STREAM_TOKEN
```

*(If you have already configured `NUXT_CLOUDFLARE_ACCOUNT_ID` for Cloudflare Images, you only need to add `NUXT_CLOUDFLARE_STREAM_TOKEN`.)*

Environment variables serve as a fallback when the admin setting is empty, so you can mix approaches — set defaults via env vars and override per-site from the UI.

### AI Providers

NuxFlow's AI-assisted writing, image generation, page/site generation, and semantic search features (see the [User Guide's AI Features section](./user-guide.md#ai-features)) work through six interchangeable providers, controlled by one `ai.provider` setting in **Admin → Settings → AI** — only one is active at a time.

#### Cloudflare Workers AI (default provider, one binding to uncomment)

AI features need **no API key and no third-party account** — just the `[ai]` binding in `wrangler.toml`. Uncomment it (it's there, commented out, in both `wrangler.toml` and `wrangler.toml.example`) before your first `wrangler deploy`, redeploy, and it's live — `ai.provider` already defaults to `workers-ai` with no other setting to touch. Cloudflare gives every account a 10,000-neurons/day free allocation before any billing kicks in, and usage beyond that bills at $0.011 per 1,000 neurons. This is one of the reasons NuxFlow requires the Workers Paid plan even for a single-site install (see Prerequisites above) — Workers AI, dynamic plugins, and password hashing all depend on it.

**It's commented out by default, unlike every other "just works" binding in this file — don't uncomment it for local `wrangler dev` use without reading this first.** Workers AI has no local simulation at all (Cloudflare's own docs: "There is no current local simulation for Workers AI"), so *declaring* the binding makes `wrangler dev` open a remote connection to the real Cloudflare edge the moment the dev server starts — which needs real authentication (`wrangler login`, run once) and otherwise fails the dev server outright with "Failed to start the remote proxy session," not a graceful fallback. This is exactly what broke this project's own E2E CI the one time the binding was left active in the template (CI has no Cloudflare credentials to log in with). If you've already run `wrangler login`, uncommenting it locally works fine and lets you exercise Workers AI-backed features against `wrangler dev` directly (you'll see a one-line warning that AI calls hit the real remote service and may incur usage charges even in local dev — expected). Otherwise, use a BYOK provider below to test AI features locally, and confirm Workers AI works after a real deploy.

#### Bring-your-own-key providers (OpenAI, Anthropic, Google Gemini, DeepSeek, Ollama)

Go to **Admin → Settings → AI**, choose a provider, and paste in an API key (for Ollama, a base URL pointing at a self-hosted instance instead — it must be reachable from the internet, e.g. through a Cloudflare Tunnel: NuxFlow runs on Cloudflare's network, so `localhost` there is never your machine). Credentials are encrypted at rest. Use this instead of Workers AI if you want a specific frontier model, or already have credits with one of these providers.

Environment variable equivalents (deployment-wide fallback, overridden by the per-site Admin UI setting): `NUXT_AI_PROVIDER`, `NUXT_OPENAI_API_KEY`, `NUXT_ANTHROPIC_API_KEY`, `NUXT_GEMINI_API_KEY`, `NUXT_DEEPSEEK_API_KEY`, `NUXT_OLLAMA_URL`, `NUXT_OLLAMA_MODEL`.

#### Cloudflare AI Gateway (optional)

Adds free response caching, request logging, and per-user spend tracking in front of whichever provider above is active — Workers AI included.

1. Cloudflare dashboard → **AI → AI Gateway → Create Gateway**. Copy the gateway ID.
2. Go to **Admin → Settings → AI → AI Gateway** in NuxFlow and enter your **Cloudflare Account ID** (right-hand sidebar on any Cloudflare dashboard page — shared with the Cloudflare Images/Stream fields above if you've already configured one of those) and the **Gateway ID**.
3. If your gateway is set to "Authenticated", also create an API token (**My Profile → API Tokens → Create Token**, with **Account → AI Gateway → Run** permission) and paste it into the **Gateway auth token** field. Leave it blank for an unauthenticated gateway.

Nothing to add to `wrangler.toml` — this is configured entirely through Settings.

#### Vectorize semantic search (optional)

Powers the "You might be looking for" fallback on the public Search page and the editor's "Related content" suggestions — a supplement to the built-in keyword search, not required for any other AI feature.

1. Create the index. Its size decides the search model, and can't be changed later:
   ```bash
   wrangler vectorize create nuxflow-content --dimensions=1024 --metric=cosine
   ```
   1024 dimensions uses `bge-m3`, which understands every language. (An index made with `--dimensions=768`, as older versions of this guide said, still works but uses an English-only model.)
2. In `apps/nuxflow/wrangler.toml`, uncomment the `[[vectorize]]` block (it's already there, commented out, with these exact values) and redeploy:
   ```toml
   [[vectorize]]
   binding = "VECTORIZE"
   index_name = "nuxflow-content"
   ```
3. That's it — no further settings to configure. Within a minute of the deploy, NuxFlow starts adding every published page to the index by itself, up to about 500 pages a minute. **Super Admin → Database → Smart search index** shows the progress.

**Switching an English-only (768) index to every language:** create a new index with the command above under a new name (e.g. `nuxflow-content-m3`), change `index_name` in the `[[vectorize]]` block — in every pool's config too, if you run pools — and deploy. Every page is re-indexed into the new index automatically; until that finishes, smart search only finds pages already done. Delete the old index afterwards with `wrangler vectorize delete <old name>`.

### Spam Protection (Turnstile)

Turnstile protects public forms from bots without showing a CAPTCHA challenge to real users.

1. Go to **Cloudflare Dashboard → Turnstile → Add Site** and add your domain.
2. Paste the widget's **site key** and **secret key** into **Admin → Settings → Integrations → Cloudflare Turnstile** and save. The secret is stored encrypted and never shown again.

Both keys must come from the same widget. Forms are only checked when a site has both: with just one, visitors aren't checked (the dashboard's setup checklist points this out).

Each site has its own pair, so a site can use its own Cloudflare account's widget. If you'd rather keep one secret for the whole installation, set it as a Worker secret instead (from `apps/nuxflow`) and leave the field in Settings empty:

```bash
wrangler secret put NUXT_TURNSTILE_SECRET_KEY
```

Settings → Integrations takes priority over the Worker secret. The older name `CLOUDFLARE_TURNSTILE_SECRET_KEY` still works. With the hosting platform switched on, customer sites don't get the Worker secret (it only works with your widget's site key). They're protected by the platform's own widget instead. See [Bot protection for customer sites](./hosting-platform.md#bot-protection-for-customer-sites).

#### Turnstile on sign-in (optional)

Every password sign-in attempt makes your Worker run a deliberately slow password check, even when the email doesn't exist. NuxFlow limits attempts from each IP address. Bots that spread their attempts across many addresses still get through, and each attempt uses CPU time you pay for. Turnstile on the sign-in form stops those bots before the password check runs.

It's off by default. To turn it on:

1. In the Cloudflare dashboard, open your Turnstile widget and add the hostname people sign in on. That's your accounts domain (for example `accounts.example.com`) if you host several sites, otherwise your site's own domain.
2. On your main site, go to **Admin → Settings → Integrations → Cloudflare Turnstile**. Turn on **Also check sign-in, password-reset and new-account requests**, then save.

It applies to every site on your installation, and to creating an account (public registration), which happens on the same domain as signing in. Passkey and Google/GitHub sign-in are not affected.

> **Do step 1 first.** If the sign-in hostname isn't on the widget's list, nobody can sign in with a password. To recover, sign in with a passkey and turn the switch off. Without a passkey, turn the switch off in the database (from `apps/nuxflow`; settings are cached, so it can take up to an hour to apply):

```bash
wrangler d1 execute <your database> --remote --command "DELETE FROM site_settings WHERE key = 'auth.turnstile_sign_in'"
```

If your secret is a Worker secret rather than saved in Settings, `wrangler secret delete NUXT_TURNSTILE_SECRET_KEY` (or the older `CLOUDFLARE_TURNSTILE_SECRET_KEY`) turns the check off straight away.

### Rate Limiting (Cloudflare WAF)

A rate-limiting rule stops one visitor from loading pages faster than any person could. You set it up once in the Cloudflare dashboard. NuxFlow has no setting for it.

**What it protects against.** NuxFlow keeps a cached copy of each public page, so most visits cost almost nothing. A script can get around that cache by adding a different made-up query string to every request (`/about?x=1`, `/about?x=2`, …), which makes your Worker build the page from scratch each time. That uses CPU time you pay for and can slow the site down. Cloudflare checks rate-limiting rules *before* a request reaches your Worker, so a blocked request costs you nothing: no Worker request and no CPU time.

**What it doesn't cover:**
- **Attacks spread over thousands of IP addresses.** Cloudflare's automatic DDoS protection handles those, and you can switch on **Under Attack Mode** in an emergency.
- **Other Cloudflare accounts.** A rule only applies to the zone (domain) you create it in. If you host several sites, create it on your platform domain. A customer whose domain is on their own Cloudflare account needs to add their own rule.

**What your plan allows.** Every plan includes rate-limiting rules. The Free plan allows one rule, counts by IP address over 10 seconds, and blocks for 10 seconds. Pro allows two rules, longer time windows, and rules that look at the query string.

#### Create the rule

1. In the [Cloudflare dashboard](https://dash.cloudflare.com/), select your zone (your site's domain).
2. Go to **Security → Security rules**, then select **Create rule → Rate limiting rules**. (On older dashboards this is **Security → WAF → Rate limiting rules**.)
3. Enter a name, for example `Limit page loads per visitor`.
4. Under **If incoming requests match**, select **Edit expression** and paste:

   ```txt
   (not starts_with(http.request.uri.path, "/api/") and not starts_with(http.request.uri.path, "/_") and not starts_with(http.request.uri.path, "/admin") and not cf.client.bot)
   ```

   This counts only public page loads. It leaves out the admin area, the requests the app makes for data, scripts and media, and verified search-engine crawlers such as Googlebot and Bingbot, so your search ranking isn't affected. If the editor rejects part of the expression on your plan, remove that part. The rule still works; it is just less precise.
5. Under **With the same characteristics**, keep **IP**.
6. Under **When rate exceeds**, enter **30** requests per **10 seconds**. A real person loads only a few pages in 10 seconds, so this catches scripts and leaves people alone, including offices and schools where many people share one IP address.
7. Under **Then take action**, choose **Block**, for **10 seconds** (fixed on the Free plan).
8. Select **Deploy**.

#### Optional: a stricter rule for query strings (Pro plan and above)

The second rule on the Pro plan can target the cache-busting trick directly by counting only page requests that have a query string:

```txt
(http.request.uri.query ne "" and not starts_with(http.request.uri.path, "/api/") and not starts_with(http.request.uri.path, "/_") and not cf.client.bot)
```

Use **20** requests per **1 minute**, counted by **IP**, and **Block** for **10 minutes**. Legitimate query strings, such as `?page=2` on the blog or a search, are rarely requested 20 times a minute by one person.

#### Check it works

Run this from your own computer, replacing the domain with yours:

```bash
for i in $(seq 40); do curl -s -o /dev/null -w "%{http_code} " "https://example.com/?test=$i"; done
```

The first responses are `200`. After about 30 they change to `429` (Too Many Requests), which means the rule blocked them. Your own IP address is unblocked again after 10 seconds. Blocked requests also appear under **Security → Events**, where you can filter by the rule's name.

> [!NOTE]
> If real visitors or a tool you rely on (an uptime monitor, for example) ever get blocked, raise the limit, or add `and not ip.src eq 203.0.113.10` with that tool's IP address to the expression.

### Visitor analytics

Gives every site an **Admin → Analytics** page: page views per day, top pages, where visitors came from, countries, and devices. It doesn't use cookies or store anything about individual visitors, so it needs no consent banner. It runs on **Cloudflare Analytics Engine**, which the Workers Paid plan includes (around 10 million recorded views a month; check Cloudflare's pricing page for the current allowance). It's optional and off by default. Set it up once for the whole installation; every site then sees only its own numbers. What the page shows is described in the [User Guide](./user-guide.md#analytics).

1. **Start recording.** In `apps/nuxflow/wrangler.toml`, uncomment the analytics block and deploy:

   ```toml
   [[analytics_engine_datasets]]
   binding = "AE"
   dataset = "nuxflow_analytics"
   ```

   There's nothing to create first: Cloudflare creates the dataset when the first view is recorded. Counting starts within the hour, as pages already in the cache refresh. If you use a different dataset name, also set the `NUXT_ANALYTICS_DATASET` variable to the same name.
2. **Create a token to read the numbers.** In the Cloudflare dashboard, go to **My Profile → API Tokens → Create Token → Custom token**. Give it a single permission, **Account → Account Analytics → Read**, for the account your Worker runs in.
3. **Save it in NuxFlow.** On your main site, go to **Admin → Super Admin → Platform → Visitor analytics**. Paste the token and your **account ID** (Cloudflare dashboard → Account home → the **⋯** next to your account name → **Copy account ID**), then select **Save**. The account ID is the same one Settings → Media and Settings → AI use, so it may already be filled in.

**Check:** visit a few pages of your site in a private window, wait a few minutes, then open **Admin → Analytics**. The dashboard's **Finish setting up your site** card also ticks this off once both steps are done.

**Local development:** unlike Workers AI, this binding works under `wrangler dev` without a Cloudflare login. Wrangler simulates it, so views are accepted but not stored, and the Analytics page can only show real data from a deployed site.

If the Analytics page says *"Cloudflare refused the analytics API token"*, the token is missing the Account Analytics Read permission or was made for a different account.

### Dynamic Plugins (KV + Worker Loaders)

Dynamic plugins run as isolated Cloudflare Workers and are stored in a KV namespace. This allows plugins to be installed or updated without redeploying the site.

**Nothing extra to set up.** The KV namespace was created in [Step 3](#step-3-create-the-kv-namespace), and the `[[worker_loaders]]` binding plus a new enough `compatibility_date` (`2026-03-02` or later) are already in `wrangler.toml`. After deploying, go to **Admin → Plugins** and use **Upload plugin** to install a plugin bundle without redeploying.

For a complete walkthrough of building and publishing your own dynamic plugin — including the CLI commands, plugin structure, Canvas block registration, and troubleshooting — see the **[External Plugin Development Guide](./plugins.md)**.

### Hosting several sites

One NuxFlow installation can run many websites, each on its own domain (see [Multi-Site Hosting](./multi-site.md)). Before you add a second site, give sign-in its own domain — NuxFlow refuses to create a second site until you have.

**Why:** accounts are shared — one login works on every site. Each site's admins can also add their own code to their site (Settings → Appearance → custom code). If people typed their password on a site's own domain, that site's code could read it, and with it get into every other site that person uses. So passwords, passkeys and account settings live on one domain that never runs any site's code, the way `accounts.google.com` or `accounts.shopify.com` do.

**What people see:** clicking "Sign in" on `tenant.com` takes them to `accounts.yourplatform.com`, showing that site's name and logo. They sign in there (or are already signed in), and are sent straight back to `tenant.com`, signed in to that site only. Their password never touches `tenant.com`.

**Set it up:**

1. Pick a hostname for it, for example `accounts.yourplatform.com`. It must not be any site's domain.
2. Route it to the Worker with a **Route**, not a Custom Domain, since it shares your platform's domain. The wildcard setup in [Multi-site → Pointing a domain at the Worker](./multi-site.md#pointing-a-domain-at-the-worker) covers it along with every subdomain site. Custom Domains for several hostnames under one domain cause intermittent, unlogged `403` errors.
3. Set the variable in `apps/nuxflow/wrangler.toml` (it isn't a secret) and redeploy:

   ```toml
   [vars]
   NUXT_PUBLIC_ACCOUNTS_URL = "https://accounts.yourplatform.com"
   ```
4. If you use Google or GitHub sign-in, add the accounts domain's callback URLs to your OAuth apps — see [Social Login](#social-login-google--github) below. One app now covers every site.
5. Passkeys created before this change were tied to a site's own domain and stop working; everyone adds a new one from their account page (`https://accounts.yourplatform.com/account`).

**Local development:** modern browsers send `*.localhost` to your own machine, so no DNS is needed. Start the dev server with the variable set:

```bash
npx wrangler dev --var NUXT_PUBLIC_ACCOUNTS_URL:http://accounts.localhost:8787
```

Your site stays at `http://localhost:8787`; sign-in happens at `http://accounts.localhost:8787`.

**Credentials each site must bring itself:** payment keys (Stripe, Lemon Squeezy, Paddle) and email-provider API keys set as deployment variables are only used by the **main site** — the one created by the first install. Every other site enters its own in **Settings**, so a site can never take payments into your account or send mail through it. A site with no email provider set up sends through Cloudflare Email Sending, and only from addresses on its own domain. AI and media-storage defaults are still shared with every site.

### Social Login (Google & GitHub)

NuxFlow supports signing in — and registering — with Google and GitHub. Both providers are optional; leave the secrets unset to keep social login disabled.

#### Google

1. Go to [console.cloud.google.com](https://console.cloud.google.com) → **APIs & Services → Credentials**
2. Click **Create Credentials → OAuth 2.0 Client ID**, choose **Web application**
3. Under **Authorized redirect URIs** add the domain people sign in on:
   - With a sign-in domain ([Hosting several sites](#hosting-several-sites)): `https://accounts.yourplatform.com/api/auth/callback/google` — this one entry covers every site.
   - A single site without one: `https://yourdomain.com/api/auth/callback/google`
   - Local development: `http://localhost:8787/api/auth/callback/google` (or `http://accounts.localhost:8787/...` if you run with a local sign-in domain)
4. Copy the **Client ID** and **Client Secret**, then add them as secrets:

```bash
cd apps/nuxflow
wrangler secret put NUXT_GOOGLE_CLIENT_ID
wrangler secret put NUXT_GOOGLE_CLIENT_SECRET
```



#### GitHub

1. Go to **github.com → Settings → Developer settings → OAuth Apps → New OAuth App**
2. Set **Authorization callback URL** to `https://accounts.yourplatform.com/api/auth/callback/github` (or `https://yourdomain.com/api/auth/callback/github` for a single site without a sign-in domain)
   - For local dev add a separate OAuth App pointing to `http://localhost:8787/api/auth/callback/github`
3. Copy the **Client ID** and generate a **Client Secret**, then add them:

```bash
wrangler secret put NUXT_GITHUB_CLIENT_ID
wrangler secret put NUXT_GITHUB_CLIENT_SECRET
```

> [!NOTE]
> **Account linking:** if a user signs in with Google using the same email address they registered with during onboarding, NuxFlow automatically links the two accounts. No manual steps are required — see the [User Guide](./user-guide.md#social-login--account-linking) for the full flow.
>
> **Several sites:** accounts are shared, so Google/GitHub sign-in is one OAuth app for the whole installation. Instead of the secrets above you can also enter the credentials in **Admin → Settings → Integrations → Social Login** on the main site (stored encrypted, no redeploy needed). Other sites don't have this setting.

---

### Email Providers

NuxFlow supports several providers for transactional mail (password resets, notifications, contact form replies).

#### Cloudflare (recommended)

Uses Cloudflare's native Email Sending Workers binding — no third-party account or API key needed. The `[[send_email]]` binding (`name = "EMAIL"`) already ships in `apps/nuxflow/wrangler.toml` — it's a one-time, deployment-wide binding shared by every site behind this Worker (one Worker, one binding, regardless of how many sites/domains it serves), so there's nothing to add here yourself.

The one thing that is per-domain is registering your sending domain with Cloudflare's Email Sending product:

```bash
wrangler email sending enable yourdomain.com
```

This adds the SPF/DKIM DNS records receiving mail servers (Gmail, Outlook, etc.) check before trusting a message. Until the domain is onboarded, Cloudflare only delivers to *verified destination addresses* in your own Cloudflare account — so password resets, invites, and notifications to anyone else won't arrive. The domain must be a zone in the same Cloudflare account as this Worker. In a multi-site install, run it once per site's custom sending domain, not once per installation. Cloudflare treats every **subdomain** as a separate sending domain too, so a site at `site-a.yourplatform.com` needs `wrangler email sending enable site-a.yourplatform.com` of its own. A zone allows 30 sending/routing domains in total, apex included. If an invite or reset email can't be delivered, NuxFlow says so on the Users page (and **Super Admin → Email** lists the failure) rather than reporting the invite as sent.

Cloudflare Email Service is for **transactional** mail only (its terms exclude marketing and bulk sends), and its sending quota is per Cloudflare account — shared by every site on the deployment. Admin → Super Admin → Email log shows per-site usage from NuxFlow's own send log. See [Email](email.md) for receiving mail (inboxes, email-to-draft).

Select **Cloudflare** as the email provider in **Admin → Settings → Email** — no redeploy needed for that part, since the binding is already present.

#### Third-party API key providers

Add the relevant secret for your chosen provider, then select it in **Admin → Settings → Email**:

| Provider | Secret |
|---|---|
| Resend | `NUXT_RESEND_API_KEY` |
| Brevo | `NUXT_BREVO_API_KEY` |
| ZeptoMail | `NUXT_ZEPTO_API_KEY` |

If no provider is configured, NuxFlow logs emails to the console in development.

### Housekeeping (optional)

The nightly jobs use these defaults. To change one, add it under `[vars]` in `wrangler.toml`:

| Variable | Default | What it does |
|---|---|---|
| `NUXT_AUDIT_LOG_RETENTION_DAYS` | `90` | Days of audit log to keep |
| `NUXT_REVISION_RETENTION_COUNT` | `20` | Revisions to keep for each page or post |
| `NUXT_STALE_CONTENT_DAYS` | `180` | Days without an update before an author is reminded to review a published page (30 at the least) |

---

## 5. After-installation checklist

NuxFlow is built to keep working when something isn't set up yet, so a missing piece often shows up as a *slow* or *quietly broken* site rather than an error message. This checklist covers the settings that matter for **every** installation. It leaves out features only some sites need, such as payments, video, or social login.

Each item says what goes wrong if you skip it and how to check it's done.

> [!TIP]
> **You don't have to check these by hand.** The admin dashboard shows a **Finish setting up your site** card that checks each item live and ticks it off once it's done. Each entry has a button that takes you to where it's fixed, plus a **How to** link back to this page. Essential items can't be skipped. Recommended ones can, and the card can be hidden once every essential item is done. It comes back by itself if something essential breaks later, for example if email starts failing.

### Do not skip

#### ☐ 1. Connect file storage (R2)

- **If you skip it:** nobody can upload images or files — the media library, AI images, starter sites, theme images and the WordPress import's images are all refused until storage is connected.
- **Do this:** run `wrangler r2 bucket create nuxflow-media` once from `apps/nuxflow`, keep the `[[r2_buckets]]` block in `wrangler.toml`, and deploy. There's nothing to type into the admin. See [Media Storage](#media-storage).
- **Check:** **Admin → Settings → Media** says *"New uploads go to Cloudflare R2"*. If it says *"No file storage connected yet"*, it isn't working.
- **Files in the database from an older build?** The same page shows how many are left, with a **Move to Cloudflare R2** button. It's safe to run more than once.

#### ☐ 2. Turn on email sending

- **If you skip it:** NuxFlow doesn't send email at all. It only writes emails to the server log, and nothing warns you. Password-reset links, user invitations, email verification, and security alerts never arrive, which can lock you out of your own site.
- **Do this:** setup already chooses **Cloudflare** when your `wrangler.toml` has the `[[send_email]]` block (the example file does); otherwise choose it in **Admin → Settings → Email**. Then run `wrangler email sending enable yourdomain.com` once for your domain. Mail goes out from `noreply@yourdomain.com` under your site's name unless you enter another From address there. See [Email Providers](#email-providers). Resend, Brevo, and ZeptoMail also work.
- **Check:** use **Send a test email** on that page, sent to an address that *isn't* on your Cloudflare account (a personal Gmail address works). Until the domain is enabled, Cloudflare only delivers to addresses verified on your own account, so a test to yourself can succeed even though other people won't receive anything.

#### ☐ 3. Use your own domain, and only that domain

- **If you skip it:** your site stays on its `something.workers.dev` address. If you add a domain but leave that address on, search engines can find two copies of every page.
- **Do this:**
  1. Add your domain ([Step 8](#step-8-add-a-custom-domain)).
  2. Once the domain works, sign in to the admin **on the new domain**.
  3. Then set `workers_dev = false` and `preview_urls = false` in `wrangler.toml` and deploy again.
- **Check:** your pages open on your domain, and the `workers.dev` address no longer serves the site.
- **If you'd rather keep the `workers.dev` address:** NuxFlow already marks it `noindex` so search engines ignore it. **Admin → SEO → Indexing** can also redirect it to your domain.

#### ☐ Running more than one site? Give sign-in its own domain

Only applies once you host a second site. Set `NUXT_PUBLIC_ACCOUNTS_URL` so passwords and passkeys are only ever entered on a domain no site's code runs on — see [Hosting several sites](#hosting-several-sites). NuxFlow won't create a second site until this is done.

#### ☐ 4. Keep your auth secret safe, and never change it

- **Why it matters:** `NUXT_BETTER_AUTH_SECRET` signs everyone's login sessions and encrypts the API keys and passwords you save in Settings (payment keys, email API keys, and so on). Changing it later signs everyone out and makes every saved key unreadable, so you'd have to re-enter them all.
- **Do this:** make sure it's a long random value (the `create-nuxflow-app` scaffolder generates one for you) set with `wrangler secret put NUXT_BETTER_AUTH_SECRET`. Keep a copy in your password manager.
- **Check:** `wrangler secret list` (from `apps/nuxflow`) shows `NUXT_BETTER_AUTH_SECRET`.

#### ☐ 5. Set up the basics for search engines and AI

- **If you skip it:** your homepage and archive pages have no description, shared links show no picture, and search engines have to find the site on their own.
- **Do this:**
  - In **Admin → SEO → Global defaults**, add a default description and a default share image. **AI suggest** can write the description for you.
  - In **Admin → SEO → AI & crawlers**, choose how AI assistants may use your content. The recommended choice lets them cite you but not train on you.
  - In the Cloudflare dashboard, check that **AI Crawl Control → Block AI bots** and **Managed robots.txt** don't contradict that choice. Those settings apply before NuxFlow sees the request.
  - Add your site to [Google Search Console](https://search.google.com/search-console) and [Bing Webmaster Tools](https://www.bing.com/webmasters). Paste their verification codes into **Admin → SEO → Social & verification**, then submit `sitemap.xml` in both. The dashboard's setup checklist shows your exact sitemap address, with links to both. Bing can import your site straight from Google Search Console.
- **Check:** **Admin → SEO → Audit** shows no red items in the site-level list at the top.

### Strongly recommended

#### ☐ 6. Turn on AI features (Workers AI)

- **If you skip it:** the AI buttons (alt text, SEO suggestions, writing help, translation, page generation) show an error, and the automatic spam filter for comments and forms is quietly off.
- **Do this:** uncomment the `[ai]` block in `wrangler.toml` and deploy. There's no API key, and there's a daily free allowance. See [AI Providers](#ai-providers). Alternatively, add an OpenAI, Anthropic, or other key in **Admin → Settings → AI**.
- **Check:** click **AI suggest** in **Admin → SEO → Global defaults**. It should fill in a title and description.

#### ☐ 7. Protect your forms from bots (Turnstile)

This applies if your site has a contact form or other forms.

- **If you skip it:** bots can submit your forms freely, and the AI spam filter is the only thing catching them.
- **Do this:** follow [Spam Protection (Turnstile)](#spam-protection-turnstile). Set **both** keys; one on its own doesn't work.
- **Check:** your contact form shows the small Turnstile check above the submit button, and a test message still arrives.

#### ☐ 8. Secure your admin account

- **Do this:** add a passkey (Face ID, Touch ID, Windows Hello, or a security key) under **Settings → Security → Passkeys & Passwordless Login** — or, with a sign-in domain ([Hosting several sites](#hosting-several-sites)), on your account page there. It's faster than a password and can't be phished. Also make sure your account's email address is one you actually receive mail at, since password resets go there.

#### ☐ 9. Know where your backups are

- **Already on:** Cloudflare keeps a restorable history of your database automatically (D1 Time Travel, 30 days on the Workers Paid plan). An operator can roll back to any minute in that window with `wrangler d1 time-travel restore`.
- **Do this too:** download a backup from **Administration → Import & backup → Backup** once your site has content, and again before big changes. It includes your content (with shop products, their stock and download files, and holiday-let calendars), settings, users' roles, membership tiers, class passes and media, and it can be restored onto a fresh installation. It leaves out what belongs to your visitors and customers: orders, bookings and appointments, event attendees, pass holders, form entries and mailing-list subscribers. Passwords and API keys (Stripe, email, AI) are left out unless you tick **Include passwords and API keys**. Tick it for a backup you'd restore after losing the database, and keep that file somewhere safe.

#### ☐ 10. Turn on IndexNow

- **Do this:** switch on **Admin → SEO → Indexing → IndexNow**, then click **Submit all URLs now** once. After that, Bing and other participating search engines hear about new and changed pages within minutes instead of days. There's no account to create.

#### ☐ 11. Limit how fast one visitor can load pages (Cloudflare rate limiting)

This is done once, in the Cloudflare dashboard, by whoever runs the installation.

- **If you skip it:** a script can request your pages over and over with a different made-up query string each time, which gets around NuxFlow's page cache. Every one of those requests makes your Worker build the page from scratch, using CPU time you pay for and slowing the site down.
- **Do this:** create one rate-limiting rule for your domain: 30 page loads per 10 seconds per IP address, with the admin area, app data and search-engine crawlers left out. It works on the Free plan. See [Rate Limiting (Cloudflare WAF)](#rate-limiting-cloudflare-waf) for the exact rule to paste.
- **Check:** the test loop in that section starts returning `429` after about 30 requests. NuxFlow can't see Cloudflare dashboard settings, so the dashboard card can't tick this one off for you: select **Skip** on it once the rule is in place.

#### ☐ 12. Turn on visitor analytics

This is done once, by whoever runs the installation, and gives every site an **Analytics** page.

- **If you skip it:** you can't see how many people visit or which pages they read, unless you add a third-party analytics script (which usually needs a cookie banner).
- **Do this:** uncomment the `[[analytics_engine_datasets]]` block in `wrangler.toml` and deploy, then add an API token with **Account Analytics Read** and your account ID in **Admin → Super Admin → Platform → Visitor analytics**. See [Visitor analytics](#visitor-analytics).
- **Check:** after visiting a few pages and waiting a few minutes, **Admin → Analytics** shows them.


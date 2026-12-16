# Hosting Platform

Turn a multi-site NuxFlow deployment into a hosted SaaS platform where customers sign up, pay via Stripe, get an isolated site automatically, and stay within plan-defined **CMS modules** and **resource limits**.

> **Prerequisite:** Hosting platform mode builds on [Multi-Site Hosting](./multi-site.md) and requires a central sign-in domain (`NUXT_PUBLIC_ACCOUNTS_URL`). For scaling across multiple Workers and D1 databases, see [Member Pools](./pools.md).

---

## Enabling hosting platform mode

Usage tracking and hosting plans are hidden until you turn them on in **Super Admin → Platform → Run this install as a hosting platform**:

- **Off (default):** Every site is unlimited, plan limits and module restrictions don't apply, and Super Admin has no Plans, Customers, or Usage pages. Usage is still counted quietly in the background so numbers are ready if you turn it on later.
- **On:** Super Admin gains **Plans**, **Customers**, and **Usage**; **Super Admin → Sites** adds **Owner** and **Billing** columns (plus operator notes, custom domain visibility, setup-link regeneration, and **Sign in as customer**); and each site's assigned plan enforces its modules and resource limits.
- **Reversible:** Turning it off again keeps every site's assigned plan, and limits/modules resume when you turn it back on.
- Only a `super_admin` can change this setting, and it is never included in site backups.

---

## Selling sites: sign-up and billing

With hosting platform mode enabled, customers can sign up, pay, and receive a site automatically using your Stripe account:

1. **Sign-up page:** `https://accounts.example.com/account/hosting/new` (link to it from your pricing page).
2. **Selection:** The customer picks a plan (monthly or yearly), names their site, chooses a subdomain (e.g. `cornercafe.example-sites.com`) and a starter layout, and creates an account if needed.
3. **Checkout:** Stripe Checkout collects payment (or card details for a free trial).
4. **Provisioning:** Seconds later, NuxFlow creates the site on the chosen plan, assigns the customer as its `admin`, and sends a "your site is ready" email.
5. **Customer management:** **My hosting** (`/account/hosting` on the sign-in domain) lists their sites. **Billing** opens Stripe's Customer Portal (card updates, invoices, plan switches, cancellation), and **Restart subscription** lets them reactivate a cancelled or paused site.

### Failed payments ("grace, then pause")

- While Stripe retries the card, the site stays online; you and the customer are notified once.
- If all retries fail (subscription paused) or the subscription ends, the site enters **maintenance mode**: visitors see a "back soon" page while the customer can still sign in, download a backup, and pay.
- When paid again, the site reopens automatically (unless you changed its status manually).
- **Ended-site retention (optional):** By default nothing is deleted automatically. Set a retention window (in days) under **Super Admin → Platform → Ended-site retention** to prune ended sites nightly past that window.
- Deleting a site with an active subscription cancels the subscription in Stripe first.

### Setup steps

1. In `apps/nuxflow/wrangler.toml`, set the domain customer sites live under and route it to the Worker with a wildcard route (see [Pointing a domain at the Worker](./multi-site.md#pointing-a-domain-at-the-worker)):
   ```toml
   NUXT_HOSTING_SITES_DOMAIN = "example-sites.com"
   ```
   Use a separate domain from your own main site so one customer's site cannot affect your primary domain's reputation.
2. Onboard that domain for Cloudflare Email Sending. Customer sites send from `noreply@example-sites.com` under their own site name.
3. On your main site, add your Stripe secret key in **Settings → Payments**.
4. **Super Admin → Platform** shows the webhook URL and the six events to select. Create the webhook in Stripe (**Workbench → Webhooks → Create an event destination**: events from your account, **Snapshot** payload style, Webhook endpoint) and paste its signing secret back on the Platform page.
5. In Stripe, configure the **Customer portal** (allow card updates, cancelling, and switching between your plans). In **Billing → Revenue recovery → Retries**: if all retries fail, **Pause the subscription**, and when the invoice that caused the pause is paid, **Resume the subscription**.
6. In **Super Admin → Plans**, give each public plan a monthly and/or yearly price, optional free trial days, and tick **Offer on the sign-up page**.

> **Tip — keep the control plane D1 clean:** If you are running a hosting business, create a member pool early (e.g. `pnpm pool:create main --from <wrangler-config>`) and set **Sign-ups get their site in** on your public plans so customer sites live in their own D1 database, separate from sign-in and billing. See [Keeping customer sites apart from sign-in and billing](./pools.md#keeping-customer-sites-apart-from-sign-in-and-billing).

**Sign-up guards** (under **Super Admin → Platform → Customer sign-up**):
- **Accept new sign-ups:** Pause new customer sign-ups without affecting existing sites or billing.
- **Terms of service link:** Requires customers to tick agreement before Stripe Checkout (recorded in checkout metadata).
- **New sign-ups a day:** Daily cap across the platform to prevent runaway sign-ups.
- Turnstile (when enabled in **Settings → Integrations**) also protects the sign-up form.

---

## Bot protection for customer sites

Customers have no Cloudflare account, so they can't make Turnstile keys of their own. Instead you provide one widget for all of them, under **Super Admin → Platform → Bot protection for customer sites**:

1. In the Cloudflare dashboard, go to **Turnstile → Add widget**, add your sites domain (e.g. `example-sites.com`) as the hostname, and choose **Managed**. Turnstile counts a hostname's subdomains in, so this one widget covers every customer site.
2. Paste the widget's site key and secret key on the Platform page and save. Pools receive them with your other platform settings.

Customer sites then show the check on their forms (contact, forms, bookings, mailing list, shop, chat) with nothing for the customer to set up. The check starts being enforced an hour after you save, so pages cached before the change, which have no widget yet, don't get their forms refused.

- A site that has moved to its **own domain** isn't covered: the widget doesn't load on hostnames outside its list. Its forms keep the hidden spam trap and rate limit, and its Settings → Integrations says so.
- A customer who does have their own Turnstile widget can enter its keys in **Settings → Integrations**, and those are used instead.
- Your Worker's `NUXT_TURNSTILE_SECRET_KEY` is never given to customer sites. Your main site uses its own Settings → Integrations keys.

---

## Customers' own domains

Every customer starts on a subdomain (`cafe.example-sites.com`) and can connect their own domain (`www.cafe.co.uk`) from **My hosting → Addresses**:

1. They enter the domain and click **Connect your own domain**. NuxFlow registers it with **Cloudflare for SaaS** (first 100 custom hostnames free, then \$0.10/month each).
2. They add the displayed CNAME record pointing at your fallback target (e.g. `customers.example-sites.com`).
3. NuxFlow checks hourly (or on **Check now**). Once validated and SSL is issued, the customer is emailed and the domain shows **Working**.
4. **Make main address** promotes it to the site's primary domain; previous addresses redirect to it automatically.

Each plan's **Own domains** limit controls how many custom domains a site may connect (`0` = not included, blank = unlimited up to 10). Deleting a site removes its custom hostnames from Cloudflare automatically.

**One-time Cloudflare setup** (on your sites domain's zone):
1. DNS: add a proxied `AAAA` record named `customers` with address `100::`.
2. **SSL/TLS → Custom Hostnames**: enable Cloudflare for SaaS and set `customers.example-sites.com` as the **fallback origin**.
3. In `wrangler.toml`, route the zone with `*/*` (instead of `*.example-sites.com/*`) so custom domains reach the Worker.
4. Create an API token with **Zone → SSL and Certificates → Edit** for that zone only, and save it with the Zone ID on **Super Admin → Platform → Customers' own domains**.

---

## Hosting plans

**Super Admin → Plans** is where you define what each plan includes. A site with no assigned plan is on the built-in **Unlimited** plan (except for platform-paid AI — see [AI on a hosting platform](#ai-on-a-hosting-platform) — and video in your Cloudflare Stream account: a site with no plan can't upload there, and any videos it already has there are paused). Changes take effect within 60 seconds across all Worker isolates.

### 1. Included CMS modules

Each plan can choose which optional CMS modules a site receives. Excluded modules are hidden cleanly from the site's admin sidebar, command palette (`Cmd+K`), `Admin → Features`, and refused server-side (`403 plan_feature`) on API and public endpoints.

| Module | Key | What it covers |
|---|---|---|
| **Blog & Podcast** | `blog` | Posts, Categories & tags, Comments, Podcast settings |
| **Multilingual & Translations** | `multilingual` | Multi-locale pages/posts & translations |
| **Forms** | `forms` | Custom multi-step/conditional forms & submissions |
| **Team Inbox** | `inbox` | Inbound email addresses, team inbox, post-by-email |
| **Mailing List** | `mailing_list` | Subscriber list & newsletter sign-ups |
| **Site Chatbot** | `chatbot` | AI chat widget & lead capture |
| **Events & Bookings** | `events` | Events, RSVPs/bookings, calendar, class passes |
| **Appointments** | `appointments` | 1-on-1 bookings, availability rules, intake forms |
| **Shop & Orders** | `shop` | Shop, Products, Orders, digital downloads |
| **Memberships** | `memberships` | Paid/free member tiers & content gating |
| **AI Assistant & Generator** | `ai` | Page/site generation, writing tools, Ask AI helper |
| **Plugins** | `plugins` | Installing and running dynamic Worker plugins |
| **Developer Tools** | `developer` | Custom content types, API keys, webhooks, audit log |

Core CMS features (**Pages**, **Media Library**, **Themes**, **Starter sites**, **Navigation**, **SEO**, **Users**, **Import & backup**, and **Settings**) are always included on every plan.

**How `Admin → Features` interacts with plans:**
- A site admin can still use **Admin → Features** to declutter their workspace by hiding modules *their plan includes*.
- Modules excluded by their plan are not shown in **Admin → Features** and cannot be enabled.
- Downgrading a site to a smaller plan never deletes existing data — excluded modules are simply hidden and locked until upgraded.

### 2. Resource & usage limits

Leave any box blank for unlimited. Monthly limits reset on the 1st of each month (UTC).

| Limit | Kind | What happens at the limit |
|---|---|---|
| **Storage** | Hard | Uploads are refused (`Your plan's storage is full`). Covers media library, AI images, imported/restored media, theme images, inbound email kept in R2, form uploads/signatures, and shop download files. |
| **Pages and posts** | Hard | Creating new content items is refused (editor, AI generation, translation, imports, restore, post-by-email, MCP). |
| **Team members** | Hard | Inviting team members or promoting a member to a team role is refused (pending invitations count). |
| **Site members** | Hard | Public member sign-ups are refused. |
| **Plugins** | Hard | Installing new plugins is refused (`0` = none). |
| **Products** | Hard | Creating new products is refused (only matters when `Shop & Orders` is included). |
| **Own domains** | Hard | Connecting additional custom domains is refused (`0` = not included). |
| **Video minutes stored** | Hard | Uploading to your Cloudflare Stream account is refused (`0` = no uploads; YouTube/Vimeo links always work; customers' own Stream accounts aren't counted). |
| **Video minutes watched a month** | Hard | Uploaded Stream videos pause until the 1st once watched minutes hit the limit (requires the Account Analytics Read token on **Super Admin → Platform**). |
| **AI credits a month** | Hard | Team AI on Workers AI is refused until the 1st (site's own API key still works). Set `0` for bring-your-own-key plans. |
| **Chat AI credits a month** | Hard | Chatbot AI pauses until the 1st and offers to take a message instead. |
| **Visitor AI credits a month** | Hard | Public/background AI ("Listen to this article", spam checks, inbox sorting, smart search, plugin AI) pauses until the 1st. |
| **Emails a month** | Hard | Ordinary outbound emails are held until the 1st. **Sign-in, password, invitation, and security emails always go out.** |
| **Emails received a month** | Hard | Inbound mail to the site's inbox/post-by-email is turned away until the 1st (forwarding still works). |
| **Page views a month** | Soft | Nothing is blocked; operator notified at 80% and 100%. |
| **Server renders a month** | Soft | Nothing is blocked; operator notified at 80% and 100%. |
| **Plugin requests a month** | Soft | Nothing is blocked; operator notified at 80% and 100%. |
| **Database size** | Soft | Approximate D1 footprint measured nightly; operator notified at 80% and 100%. |

### 3. Cloudflare add-ons

- **Image resizing (Cloudflare Image Transformations):** Lets the site enable on-the-fly image resizing in **Settings → Media** (billed to your Cloudflare zone: 5,000 unique transformations/month free, then \$0.50 per 1,000). Off by default on every plan.
- **EU data storage:** Lets customers on the plan have their site's database and files stored in the EU. Off by default on every plan. See below.

#### Offering EU data storage

You need somewhere in the EU to put the sites first: create an EU pool (`pnpm pool:create <name> --from wrangler.cloud.toml --jurisdiction eu`, see [pools](./pools.md#what-an-eu-pool-covers)) and connect it. Then tick **EU data storage** on the plans that include it.

- **At sign-up**, customers on those plans choose where their site's data is stored: **Standard** or **In the EU**. An EU choice only ever uses a place marked **EU** in Super Admin → Pools, even if the plan's own pool is somewhere else.
- **Visitors in the UK, EU, Norway, Iceland, Liechtenstein and Switzerland start on In the EU**, as long as the plan includes it and there's room. Everyone else starts on Standard. The form says why, and anyone can change it. Expect your EU pool to fill faster than the others, so give it plenty of room.
- **If no EU place has room**, the choice is shown as not available. If the last one fills up while someone is signing up, they're stopped before they pay and you're told. If no EU pool can be reached after they've paid, the site waits: it's tried again each time Stripe resends the payment, and you're told.
- **Existing customers** on those plans see **Request EU data storage** in **My hosting**. It doesn't move anything. You get a notification, and the site is marked **Wants EU** in Super Admin → Sites. Agree a time with the customer, then use [Move](./pools.md) and pick a place marked **(EU)**.
- **My hosting** shows "Database and files stored in the EU" for sites that are.
- **Changing plan doesn't move a site.** One that moves to a plan without EU data storage stays where it is.

Describe it to customers as "stored in the EU", not "only processed in the EU". It covers the site's database and files. It doesn't cover sign-in accounts and billing (unless your main install is in the EU too), AI tools, email or Stripe.

### 4. Threshold notifications & owner visibility

- **Operator alerts:** An hourly task checks every site on a plan and sends you an in-app notification + email once per limit per month at **80%** and **100%**.
- **Site owner dashboard:** Admins on a plan with limits or features see a **Your plan** card on `/admin` showing current usage bars, included features, and a **Change plan** link.

---

## AI on a hosting platform

A customer site's AI runs in one of two ways:

- **On Workers AI (paid by you):** Default when the site has no API key in **Settings → AI**. Counted in **AI credits** against **AI credits a month** (team), **Visitor AI credits a month**, and **Chat AI credits a month**. Smart search embeddings always run on Workers AI.
- **On the site's own key:** Adding an OpenAI, Anthropic, Gemini, or DeepSeek key in **Settings → AI** bills the customer directly and is never counted against plan limits or the daily cap.

**Customer sites need a plan for platform-paid AI.** A customer site with no assigned plan gets no Workers AI on your account (only its own key works). Assign any plan (even with blank limits) to include it. Your primary site never needs a plan.

**No Ollama for customer sites:** Ollama is hidden and refused on customer sites for SSRF protection; your primary site can still use it.

### How AI credits are weighted

| AI use | Credits |
|---|---|
| Writing tools, SEO suggestions, spam checks (fast model) | 1 per 1,000 tokens (usually 1–3) |
| Page/site generation, image descriptions, translation (larger model) | 5 per 1,000 tokens (page ~20–60) |
| Generating an image | 10 |
| Dictation | 2 |
| "Listen to this article" | 1 per 1,000 characters |
| Smart search (indexing or query) | 1 |
| Chatbot answer | 1 per 1,000 tokens (~3) |
| Chatbot learning pages | 1 per 10 chunks |

**Platform-wide daily cap:** Under **Super Admin → Platform → AI you pay for**, set a daily credit ceiling across all customer sites on a Worker (UTC) as a safety brake.

---

## Usage

**Super Admin → Usage** shows each site's monthly usage (UTC), sortable by column and clickable for 30-day sparklines:

- **Minute-batched metrics:** Views, Renders, API requests, AI calls, AI credits, Visitor AI credits, Emails sent, Inbound emails received, Plugin calls.
- **Hourly metrics:** Video minutes watched.
- **Nightly snapshots (3 AM UTC):** Storage (R2), Pages/content count, Team count, Members count, Plugins count, Database size (D1 estimate).
- History is retained for **400 days** with zero visitor PII stored.

---

## Promotions, Tax & Grandfathering

- **Stripe Promotion Codes & Black Friday Deals:** Enable **Allow Stripe promotion codes at checkout** under **Super Admin → Platform**. Customers can enter codes during sign-up (`/account/hosting/new`) or when restarting an ended subscription. Net discounted MRR and active discount details are tracked in **Super Admin → Customers**.
- **Automatic Tax & B2B VAT IDs:** Enable **Stripe Tax** and **Collect B2B Tax / VAT IDs** under **Super Admin → Platform**.
- **Price-Rise Cohorts & Migration:** Changing a plan's price in **Super Admin → Plans** creates a new Stripe Price and leaves existing subscribers grandfathered on their original price (`isLegacyPrice`). Operators can schedule a renewal-time migration to the current plan price from **Super Admin → Customers** (`POST /api/v1/admin/customers/migrate-price`).
- **Customer Access & Ownership Transfer:** Operators can ban/suspend customer accounts (`POST /api/v1/admin/customers/:userId/ban`) or transfer site ownership (`POST /api/v1/admin/sites/:id/transfer`). Customers can also self-serve transfer active sites from **My hosting** (`POST /api/accounts/hosting/sites/:id/transfer`). Either way the new owner must already have an account that has confirmed its email address or holds a team role somewhere — the same rule as invitations, so a site is never handed to an account someone else pre-registered with that address (409 `owner_email_unverified` otherwise).

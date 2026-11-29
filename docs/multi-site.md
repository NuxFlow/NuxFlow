# Multi-Site Hosting

A single NuxFlow deployment can host any number of independent websites, each on its own domain. All sites share one Cloudflare Worker and one D1 database, but their content, users, settings, themes, and plugins are completely isolated from one another.

## How routing works

Every incoming request carries a `Host` header. The multi-site middleware reads that header and looks up a matching record in the `sites` table. Everything downstream — content queries, authentication, permissions, and plugins — is scoped to the resolved site.

If no site matches the incoming domain, NuxFlow falls back to a single-site rule: if there is exactly one site in the database, all requests are served by that site regardless of the domain. This allows you to access your admin panel after migrating to a new domain before you have updated the record.

The stored domain only self-heals to match the live request on `/admin` traffic — not on public pages or crawler requests (`/robots.txt`, `/sitemap.xml`, etc.). This matters if you ever point a second, not-yet-onboarded domain at the same Worker: without this restriction, any stray request to that unclaimed domain (even a bot fetching `/robots.txt`) would silently reassign your real site's domain away from its actual production domain. Visiting `/admin` on the new domain while logged in is what actually confirms the migration.

> [!NOTE]
> The single-site fallback only triggers when there is **one** site in the database. Once you add a second site, every domain must resolve to an explicit record.

### The "Magic Mirror" Architecture (Single Worker)

A common point of confusion is whether you need to deploy separate Cloudflare Workers for each custom domain. **You do not.** 

A single NuxFlow deployment runs on exactly **one Cloudflare Worker** and connects to **one database**. The Worker acts like a "magic mirror":
1. When a visitor requests `xyz.com`, the request hits your single Worker.
2. The Worker inspects the HTTP `Host` header (`xyz.com`).
3. It queries the database to see which site record has `domain = 'xyz.com'`.
4. It isolates and scopes all database queries specifically to that site's ID.

This allows you to host an unlimited number of custom domains with absolute data separation under a single, low-cost serverless Worker deployment.

---

## Before your second site: a sign-in domain

Accounts are shared across every site — one login, one password. Because each site's admins can add their own code to their own pages, nobody types their password on a site's domain. Sign-in, passkeys and account settings live on a separate **sign-in domain** (for example `accounts.yourplatform.com`) that never runs any site's code; each site receives a login that works on that site only. NuxFlow won't create a second site until this is set up — see [Installation → Hosting several sites](./installation.md#hosting-several-sites) for the three steps.

> [!IMPORTANT]
> **If you host other people's sites, don't put them under your sign-in domain's parent domain.** A site's code can set a cookie for its whole parent domain, so a customer at `site-a.yourplatform.com` could plant their own login in a visitor's browser for `accounts.yourplatform.com`. Give customer sites a domain of their own (`yourplatform-sites.com`) and add that domain to the [Public Suffix List](https://publicsuffix.org/submit/), so browsers treat each customer's subdomain as separate. Subdomains for sites you run yourself are fine.

---

## Adding a new site

New sites are created from within the super admin panel of any existing NuxFlow instance. You must be logged in with a `super_admin` role.

### Step 1 — Open the Sites panel

In the admin sidebar, open the **Super Admin** group at the bottom and click **Sites**. This page lists every site in the deployment and their current status. The section is only visible to users with the `super_admin` role.

### Step 2 — Create the site

Click **New site** and fill in the following fields:

| Field | Description |
|---|---|
| **Site name** | A human-readable label shown in the admin panel |
| **Domain** | The hostname the site will respond to, e.g. `example.com`. A pasted URL is fine — it's stored as the bare lower-case hostname. Each domain can belong to one site only, and only a super admin can change it later. |
| **Default locale** | BCP 47 language tag, e.g. `en`, `fr`, `de` (defaults to `en`) |
| **Timezone** | IANA timezone string, e.g. `Europe/London`, `America/New_York` (defaults to `UTC`) |

Click **Create site**. The new site record is created immediately with a status of `active`, but it can't be accessed yet — see the next step.

### Step 3 — Copy the one-time setup link

Creating the site immediately shows a **setup link**: a URL of the form `https://example.com/setup?token=...`, next to a **Copy** button. This is your only chance to get it — only a hash of the token is stored, so if you navigate away without copying it, it cannot be shown again (delete the site record and create it again if that happens).

> [!WARNING]
> The token only works as part of that exact URL — there's no field anywhere to type or paste the token by itself. Visiting the bare domain (`https://example.com/setup` with no `?token=...` in the address) fails with **"Invalid or missing setup token."** Copy the full link and paste it directly into your browser's address bar.

Send that link to whoever will configure the site, or paste it into your own browser if that's you. Opening it runs the same Setup Wizard as a first install — site details, admin account and a starter template (Landing, Blog, Portfolio, Blank); email uses Cloudflare Email by default, changeable later in Settings → Email — and fully seeds the new site's content types, homepage, and taxonomies automatically. If whoever completes it already has an account (on any site), they enter that account's existing email and password in the admin-account step rather than creating a new one — NuxFlow checks the password and makes that account the new site's `admin`. (Not `super_admin`: that stays with the platform operator. A super admin can still grant it deliberately.)

A setup attempt that fails or is abandoned partway through doesn't consume the token, so the same link can be reused until setup completes successfully.

---

## Pointing a domain at the Worker

NuxFlow runs as a single Cloudflare Worker, so every site's domain — and the central sign-in domain — has to be routed to it. Cloudflare offers two ways: **Routes** and **Custom Domains**. Which one to use depends on whether hostnames share a parent domain.

> [!IMPORTANT]
> **Several hostnames under one domain (`yourplatform.com`, `accounts.yourplatform.com`, `site-a.yourplatform.com`, …) must use Routes, not Custom Domains.**
>
> Each Custom Domain gets its own certificate, and every one of those also lists the parent domain. Browsers reuse a secure connection opened for one hostname to fetch another the certificate covers; Cloudflare then sees a request for `yourplatform.com` arriving on a connection opened for `site-a.yourplatform.com` and refuses it with an **empty, unlogged `403`** (Chrome: "Access to … was denied"). It's intermittent, switches between sites depending on which you visited last, and never appears in your Worker's logs. With Routes, every hostname shares the domain's one wildcard certificate, which Cloudflare handles correctly.

### Option A — Routes with a wildcard (recommended for a platform domain)

Use this for your platform's own domain: the primary site, the accounts domain, and any sites you host as its subdomains. Once set up, **new subdomain sites need no Cloudflare changes at all**.

1. **DNS** — in the Cloudflare dashboard → your domain → **DNS** → **Records**, add two proxied (orange cloud) records. `100::` is a placeholder address used when a Worker answers instead of a server:

   | Type | Name | IPv6 address | Proxy |
   |---|---|---|---|
   | AAAA | `@` | `100::` | Proxied |
   | AAAA | `*` | `100::` | Proxied |

2. **Routes** — declare them in `apps/nuxflow/wrangler.toml` and deploy (`pnpm run deploy` from `apps/nuxflow`):

   ```toml
   [[routes]]
   pattern = "yourplatform.com/*"
   zone_name = "yourplatform.com"

   [[routes]]
   pattern = "*.yourplatform.com/*"
   zone_name = "yourplatform.com"
   ```

3. **Other Workers on the same domain** (e.g. a separate demo Worker at `demo.yourplatform.com`) need their own, more specific route such as `demo.yourplatform.com/*` — the most specific route always wins over the wildcard.

4. **`www` and other unused addresses** — the wildcard sends *every* subdomain to NuxFlow, including ones no site uses (`www.yourplatform.com`, typos). Those get a plain 404 "Site not found" page. To send `www` to your main site instead, add a redirect rule (a **single redirect**, not Bulk Redirects): your domain → **Rules** → **Overview** → **Templates** → **Redirect from WWW to root** → **Deploy**. It runs before the Worker, so NuxFlow needs no change. (If one of your sites *is* `www.yourplatform.com`, skip this.)

The domain's free Universal SSL certificate (`yourplatform.com` + `*.yourplatform.com`) covers everything, so there's nothing to wait for. Note that it covers one level of subdomain only: `a.yourplatform.com` works, `a.b.yourplatform.com` doesn't.

### Option B — Custom Domain (a customer's own, separate domain)

Fine when a site's domain is the **only** hostname this Worker serves in that Cloudflare zone — typically a customer's own domain such as `theircafe.co.uk`, which shares nothing with your platform domain.

1. Open **Workers & Pages → nuxflow → Settings → Domains & Routes**
2. Click **Add** → **Custom Domain**
3. Enter the hostname you registered in the site record (e.g. `theircafe.co.uk`)
4. Cloudflare creates the DNS record and certificate automatically, usually in under two minutes

If that customer later also wants `www.theircafe.co.uk`, switch that domain to Routes (Option A) instead of adding a second Custom Domain in the same zone, for the same reason as above. Domains on DNS outside Cloudflare need [Cloudflare for SaaS](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/) (custom hostnames), which also uses routes.

### Email for each site

A new site can't email anyone outside your own Cloudflare account until its domain is onboarded for Cloudflare Email Sending, and that includes subdomains: `site-a.yourplatform.com` is onboarded separately from `yourplatform.com` (Cloudflare dashboard → **Email Service** → **Email Sending** → **Onboard Domain**, or `wrangler email sending enable site-a.yourplatform.com`). Until then, its invite and password-reset emails only reach addresses verified in your Cloudflare account, and the Users page warns that an invite email wasn't sent. See [Email Providers](installation.md#email-providers) for the details and the per-zone limit.

### Keep `wrangler.toml` and the dashboard in step

Wrangler treats the `[[routes]]` in `wrangler.toml` as the full list for this Worker: a route or Custom Domain added only in the dashboard is reported as drift on the next deploy, and Wrangler offers to remove it. Declare every route and Custom Domain in `wrangler.toml` (a Custom Domain is `pattern = "theircafe.co.uk"` plus `custom_domain = true`). With the wildcard route from Option A, subdomain sites never need an entry.

---

## Setting up & Administering the New Site

Because NuxFlow resolves your site context dynamically based on the request's hostname, **each site is administered by visiting the admin panel on its own domain.**

### 1. The Domain-Aware Dashboard
The admin dashboard is fully domain-aware. You do not manage your secondary sites from the primary `nuxflow.dev/admin` panel. Instead:
- To manage **`nuxflow.dev`**, you visit `https://nuxflow.dev/admin`.
- To manage **`xyz.com`**, you visit `https://xyz.com/admin`.

Any pages, blog posts, forms, media assets, or settings you create while logged into `https://xyz.com/admin` are strictly scoped to `xyz.com` and will never leak or display on your other domains.

### 2. Signing in
Visiting `https://xyz.com/admin` directly won't work until setup is completed on that domain — a newly created site record redirects any request to `/setup` and rejects it without the one-time token from Step 3 above. Complete setup via the copied setup link first.

After that, **Sign in** on `xyz.com` goes to the sign-in domain, shows xyz.com's name and logo, and comes straight back to `xyz.com/admin` signed in. Someone already signed in there (to any site) just passes through. The login they get on `xyz.com` works on `xyz.com` only; signing out, from any site or from the sign-in domain, signs them out of every site.

- **The platform operator (super admin)** can open any site's admin with read-only access, and runs platform actions (Super Admin → Sites, Usage, database export, suspending sites) from the main site.
- **Site teams:** once setup is complete, the site's admin invites editors and authors from **Admin → Users**. Their roles apply to that site only.
- **Account settings** — password, passkeys, connected Google/GitHub accounts, downloading your data, deleting your account — are on the sign-in domain's account page (`https://accounts.yourplatform.com/account`), not in any site's admin.

Each site's data is scoped by its internal site ID, so content, media, forms, and settings created here will never appear on other sites.

---

## Running a hosting platform

If you want to sell hosted sites with plans, **CMS module entitlements**, **resource limits** (storage, AI credits, emails, video, custom domains, views/renders), **Stripe billing**, and **usage tracking**, see the dedicated **[Hosting Platform Guide](./hosting-platform.md)**.

As a platform grows, its sites can also be spread across multiple Workers and D1 databases: see **[Member Pools](./pools.md)**.

## Managing site status

Each site has one of three statuses that you can update via the API or the admin panel.

| Status | Behaviour |
|---|---|
| `active` | Normal operation — all requests are served |
| `maintenance` | Public pages return a 503 maintenance page; the admin panel and API remain accessible |
| `suspended` | Everything is closed — public pages, admin, API and sign-in — for everyone except a super admin; scheduled posts wait until it's reactivated |

To change a site's status, send a `PATCH` request to `/api/v1/admin/sites/:id`:

```bash
curl -X PATCH https://yourdomain.com/api/v1/admin/sites/SITE_ID \
  -H "Content-Type: application/json" \
  -d '{"status": "maintenance"}'
```

You must be authenticated as a super admin for this request to succeed.

---

## Removing a site

Deleting always wipes everything the site owns: content, media, forms, settings, themes and plugins, and also what it keeps outside the database — every file in storage, received email, videos in Cloudflare Stream, search entries, and its data in KV (every saved version of its themes, plugin code, its video signing keys).

Before anything is removed, NuxFlow cancels the site's paid subscriptions:

- **Members' memberships** are cancelled with the site's payment provider, so nobody keeps being charged for a site that's gone. Stripe and Paddle end them at once; Lemon Squeezy can only end them at the end of the paid period, which still stops every renewal.
- **The site's hosting subscription**, if a customer pays for it, is cancelled in Stripe.

If a provider can't be reached, the deletion is refused and nothing is changed. Cancel the subscription with the provider yourself, then try again.

Accounts that only belonged to the deleted site are removed too. That includes accounts created by an invitation to the site that was never accepted. An account is kept if the person still has a role or a pending invitation on another site — including a site in a [member pool](pools.md) — or a hosting subscription for another site. If a pool can't be reached to check, every account is kept.

A site that is being moved between pools can't be deleted until the move finishes or is cancelled (a failed move must be cancelled first). What happens to the `sites` row itself depends on which of the two delete paths you use.

### Super Admin → Sites (cross-site)

Send a `DELETE` request to `/api/v1/admin/sites/:id`, or use **Super Admin → Sites** in the dashboard:

```bash
curl -X DELETE https://yourdomain.com/api/v1/admin/sites/SITE_ID
```

You must be viewing a *different* site's domain than the one you're deleting — this endpoint refuses to delete the site you're currently on. It always fully removes the row, regardless of how many other sites exist. There's no confirmation step here and no undo. Sites in member pools are deleted from here too: the pool first cancels the members' subscriptions (and refuses if it can't), then the control plane cancels the site's hosting subscription, removes its own domains from Cloudflare, has the pool delete the site, updates the routing, and removes the accounts nothing needs any more.

If some files or domains couldn't be removed, the response lists them (`failedMediaDeletes`, `leftoverDomains`) instead of an empty `204`, and **Super Admin → Sites** shows them until you close the notice. Remove those by hand in your storage provider or under **SSL/TLS → Custom Hostnames** in Cloudflare.

After deleting, remove its Custom Domain (Option B) from the Cloudflare dashboard and from `wrangler.toml`. A subdomain served by the wildcard route (Option A) needs no change: with no site record, its address shows a 404 "Site not found" page.

### Settings → Danger Zone (self-service, per-site)

The Danger Zone tab in **Admin → Settings** always targets whichever site's domain you're currently on, and behaves differently depending on whether that site is the **main** site — the primary site, set by the first-ever install — or an **addon** site:

- **Site in a member pool:** refused. Delete it from **Super Admin → Sites** on the control plane, which also cancels its hosting subscription and removes its domains.
- **Only site in the deployment:** fully deleted, exactly like the cross-site path above. You're signed out and taken to the ordinary fresh-install `/setup` wizard.
- **Main site, while addon sites still exist:** blocked with a 409 and the list of addon domains that must be deleted first — including sites in member pools, which depend on the main site's settings just as much. The UI shows this list up front so you don't have to attempt the delete to find out.
- **Addon site:** fully deleted, same as the cross-site path — the row is dropped entirely rather than kept around in any reset state, so it doesn't linger as a phantom entry that would block a later main-site deletion. You're signed out here too: this delete only ever targets the domain you're currently on, and once that domain no longer has a site, a session cookie for it is meaningless — cookies don't carry over to your other domains anyway, since they're genuinely separate origins, not subdomains of one parent. You land on this domain's home page. To bring the deleted domain back, create it again from **Super Admin → Sites → New** on a site you can still reach — the same flow as adding any other new site — which issues a fresh one-time setup link.

> [!WARNING]
> Whichever path you use, download the site's backup (**Administration → Import & backup → Backup**) before deleting a site with live content — a full delete has no undo. D1 Time Travel can also restore the database to an earlier moment, but that rolls back every site in it, and it doesn't bring back deleted files.

---

## Social login across sites

Google and GitHub sign-in happen on the sign-in domain, so **one OAuth app serves every site** — there's nothing to set up per domain, and GitHub's one-callback-URL limit no longer matters.

- Register one callback URL per provider: `https://accounts.yourplatform.com/api/auth/callback/google` and `…/callback/github`.
- Enter the credentials either as the `NUXT_GOOGLE_CLIENT_ID` / `NUXT_GOOGLE_CLIENT_SECRET` / `NUXT_GITHUB_CLIENT_ID` / `NUXT_GITHUB_CLIENT_SECRET` variables, or in **Admin → Settings → Integrations → Social Login** on the main site (the settings win over the variables). Other sites don't show this setting.

See [Installation → Social Login](./installation.md#social-login-google--github) for creating the apps.

---

## Roles and access across sites

User accounts are global — a user can hold a role on any number of sites using the same login. Roles are always resolved against the site that handled the request, so a user with `editor` access on site A and `viewer` access on site B will see different permissions depending on which domain they are visiting. Someone with no role on a site can't open its admin at all.

`super_admin` is the platform operator's role. It gives read-only access to every site's admin, and platform actions (managing sites, the whole-database export) work only on a site where the operator actually holds `super_admin` — normally the main one.

**Inviting someone who already has an account.** Accounts are shared, so inviting an address that already exists adds a role to that account. If the account has never proven it owns its email address (not verified, and no staff role anywhere), the invitation waits instead: the person gets an "Accept invitation" email, and the role only appears once they set a password through it. The existing account is never changed or locked by an invitation.

**Deleting an account** removes it from every site, cancels its paid subscriptions on each site first, and is refused while the person is the only admin of any site.

See the [Installation Guide](./installation.md) for details on how to assign roles to users.

---

## Running Separate NuxFlow Instances

The multi-site approach described above — multiple domains on one Worker and one database — is the right choice for most hosting scenarios. However, there are cases where you might want to run **completely separate, independent NuxFlow deployments**, each with its own Worker, its own database, and no shared infrastructure:

- Hosting sites for different clients where strict billing or operational isolation is required
- Running a staging environment that is fully independent of production
- Segmenting categories of sites (e.g. a set of e-commerce sites on one instance, a set of blogs on another)

### The worker name is not baked into the code

Renaming or duplicating a NuxFlow deployment is a `wrangler.toml`-only change. No application code or server routes reference the worker name — it only appears in two places:

```toml
name = "nuxflow"          # The Worker's name on Cloudflare
database_name = "nuxflow" # The D1 database's display name (independent of the worker name)
```

The binding names that the application actually uses (`DB`, `PLUGIN_KV`, `LOADER`) stay the same regardless of what the worker or database is called. You can rename one, both, or neither — the code does not care.

### Setting up a second deployment

The quickest way is a second copy of the project (a new `git clone` in another folder), then from that copy:

```bash
pnpm install
pnpm nuxflow:install --name my-blog-platform
```

It creates the new Worker's own D1 database, KV namespace and R2 bucket (`my-blog-platform`, `my-blog-platform-plugin-kv`, `my-blog-platform-media`), its own auth secret, and deploys it. Use a separate copy because each copy's `apps/nuxflow/wrangler.toml` belongs to one deployment: the command refuses to point an already filled-in one at a different name.

To do it by hand instead, start from `apps/nuxflow/wrangler.toml.example` and update the following before deploying:

**1. Change the worker name**

```toml
name = "my-blog-platform"
```

**2. Create and wire up a new D1 database**

```bash
wrangler d1 create my-blog-platform
```

Paste the returned `database_id` into the new `wrangler.toml`:

```toml
[[d1_databases]]
binding = "DB"
database_name = "my-blog-platform"
database_id = "YOUR_NEW_DATABASE_ID"
```

**3. Create new KV namespaces**

```bash
wrangler kv namespace create PLUGIN_KV
wrangler kv namespace create PLUGIN_KV --preview
```

Paste both IDs into `[[kv_namespaces]]`.

**4. Create a new R2 media bucket**

```bash
wrangler r2 bucket create my-blog-platform-media
```

Update `bucket_name = "my-blog-platform-media"` under `[[r2_buckets]]` in the new `wrangler.toml`.

**5. Set secrets for the new worker**

Pass `--name` to target the correct Worker:

```bash
wrangler secret put NUXT_BETTER_AUTH_SECRET --name my-blog-platform
```

Then build and deploy as normal. The second instance appears as a separate Worker in your Cloudflare dashboard, has its own D1 and KV, and shares no data with the first.

> [!NOTE]
> Each NuxFlow instance runs its own setup wizard (`/setup`) and maintains its own user database. Super admin accounts do not cross instance boundaries — a super admin on one instance has no access to another.

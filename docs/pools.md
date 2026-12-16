# Member Pools

A hosting platform can spread its sites over several Workers, each with its own D1
database. Each extra Worker is a **member pool**. Pools let you:

- keep a particular client's sites apart from everyone else's, in their own database;
- give new releases to some sites first (see [Release rings](./release-rings.md));
- keep each D1 database well under its 10 GB limit as the platform grows.

**An ordinary install never needs any of this.** With no pools, nothing on this page
applies, and nothing extra has to be set up.

## How it fits together

| Part | What it does |
|---|---|
| **Control plane** | Your main deployment (e.g. nuxflow.cloud). Sign-in, billing, plans, Super Admin and platform settings all live here. It can also hold sites itself. |
| **Member pool** | Another deployment of the same code, with `NUXT_POOL_ID` set. It holds sites only. |
| **Router** | A small Worker (`packages/router`) on the customer sites' domain. It sends each request to the pool that holds that address, or to the control plane. |

The control plane talks to each pool over a private **service binding**, never over the
internet. A pool is "connected" simply by having that binding in the control plane's
wrangler config. Everyone signs in once, at the control plane's sign-in domain, and that
sign-in works on sites in every pool.

## Creating a pool

From `apps/nuxflow`:

```bash
pnpm pool:create <name> --from wrangler.cloud.toml [--ring 1|2] [--location weur]
```

It creates the pool's D1 database and KV namespace, writes its config
(`wrangler.pool-<name>.jsonc`, not committed), deploys it with its own secret, and adds
it to `release-targets.json`. Running it again is safe: it finds what already exists.

Options for particular clients:

| Option | What it does |
|---|---|
| `--location weur` | Where the pool's database lives (`weur`, `eeur`, `apac`, `oc`, `wnam`, `enam`). A hint, not a promise. |
| `--own-bucket` | The pool gets its own R2 bucket for files (`nuxflow-pool-<name>-media`) instead of sharing the platform's. For a client whose contract asks for separate storage. |
| `--bucket <name>` | The same, with a bucket name you choose. |
| `--jurisdiction eu` | **An EU pool**: its database, its KV namespace and its own bucket are created in Cloudflare's EU jurisdiction, so what's in them is stored in the EU. Can't be combined with `--location`, and can't be added to or taken off a pool later. |

#### What an EU pool covers

Say "**stored in the EU**", not "only processed in the EU". Cloudflare's jurisdiction
setting controls where data is kept, not where a visitor's request is handled.

| Stored in the EU | Not covered |
|---|---|
| The pool's database: pages, settings, members, form answers, bookings, orders, inbox | Sign-in accounts and billing, which live on your control plane (unless that's in the EU too) |
| The pool's files: media, email attachments, form uploads, downloads | Smart search and the chatbot's index (Vectorize), which hold page titles and a numeric summary of the text |
| The pool's KV: plugin code, theme CSS | Anything sent to an AI model, an email provider, Stripe or Cloudflare Stream |
| | Copies of public pages and of KV values that Cloudflare caches near visitors, plus logs and visitor statistics |

To cover sign-in accounts as well, create the control plane's own resources in the EU
(`pnpm nuxflow:install --jurisdiction eu`, or see
[Storing your data in the EU](./installation.md#storing-your-data-in-the-eu)).

Places whose data is stored in the EU have an **EU** tag in Super Admin: Pools, Sites,
Database, Usage, Customers, and the lists where you choose a place (New site, Plans, Move).
The tag comes from `NUXT_DATA_JURISDICTION = "eu"` in the Worker's config, which the scripts
write when they create the resources. It only reports where the data is: adding it by hand
moves nothing. To let hosting customers choose the EU themselves, see
[Offering EU data storage](./hosting-platform.md#offering-eu-data-storage). Give a pool a new name if one that isn't in the EU already uses it;
`pool:create` refuses to reuse a database or KV namespace stored somewhere else.

It then prints two snippets:

1. A service binding for the **control plane's** config. Add it and deploy the control plane.
2. A service binding for the **router's** config. Add it and deploy the router.

Then open **Super Admin → Pools** and click **Send platform settings**. The pool shows
its release, its newest database migration and its sites.

The router's own setup is in `packages/router/README.md`.

## Keeping customer sites apart from sign-in and billing

Your control plane does two jobs: it runs the business (sign-in, billing, Super Admin) and
it can hold sites. While customer sites live on it, every release for them also updates
sign-in and billing, and a bug in a new site feature could reach them.

Once you have a few customers, keep the control plane for your own site only:

1. Create a pool for ordinary customers, e.g. `pnpm pool:create main --from wrangler.cloud.toml`,
   and connect it.
2. In **Super Admin → Plans**, set every plan's **Sign-ups get their site in** to `main`.
3. In **Super Admin → Sites**, **Move** each customer site into `main`.

**Super Admin → Pools** reminds you while any customer site or plan still uses the control
plane. From then on, new code reaches customers through their pools (see
[Release rings](./release-rings.md)), and the control plane can be updated less often. It
still needs updating now and then: the control plane and its pools work together across one
release's difference, not many.

## Putting sites in a pool

- **By hand:** Super Admin → Sites → **New site** → *Where*: pick the pool and enter the
  owner's name and email. The owner gets an email to set their password, or a "your site
  is ready" email if they already have an account.
- **Sign-ups from your shop:** in Super Admin → Plans, set **Sign-ups get their site in**
  on a plan. New customers on that plan get their site in that pool. If the pool isn't
  connected, the site is made on the control plane instead and you're told.

Sites in a pool work like any other: billing, plans and limits, usage, invitations,
**inbound email** (mail still arrives at the control plane and is passed on),
**customers' own domains** (My hosting → Addresses), and Super Admin diagnostics
(**Email log** and **Database** stats aggregate across all connected pools).

## Moving a site to another pool

Super Admin → Sites → the **Move** button (two arrows) on the site's row. Choose where
it goes: another pool, or the control plane itself. A move takes a few minutes:

1. **Pause changes.** Visitors see the "down for maintenance" page. The site's team can
   look around the admin but can't save. NuxFlow waits about 35 seconds, so every server
   has noticed the pause.
2. **Copy.** Everything the site owns is copied, with the same IDs: pages, posts, media
   records, forms and answers, inbox, members and their memberships, mailing list, plugins
   and their stored data, themes, settings, redirects, usage history. Media files and
   email attachments stay where they are when both sides share the platform's bucket;
   when the destination has its own (`--own-bucket`, or an EU pool), they're copied too,
   and the totals checked.
3. **Check.** Mail that arrived during the copy is copied too. Then the number of rows in
   every table must match on both sides. If anything doesn't match, the move stops and
   nothing is switched.
4. **Switch.** The copy goes live and the router sends the site's addresses to it.
5. **Remove the old copy**, about a minute and a half later, once the router has caught up.

Keep the dialog open until it's done. If you close it, the move pauses (the site stays
paused) and the Sites page shows a banner to continue it. Until the switch, **Cancel move**
removes the copy and unpauses the site where it was.

Good to know:

- **Into the EU:** choose a place marked **(EU)**. The old copy is deleted after the move,
  but Cloudflare can keep database restore points (Time Travel) for up to 30 days.
- **Out of the EU:** you have to tick a box first. Ask the site's owner before you do.
- People signed in to the site have to sign in again.
- If the site uses the **shared email address** (`name+box@your-inbound-domain`), that
  address changes, because a pool's addresses carry the pool's name. The site's
  **Inbox → Addresses** page shows the new one. Addresses on the site's own domain don't
  change.
- Scheduled posts that fall due during the move go out just after it, from the new home.
- The platform's own main site can't be moved.
- A site whose media files are linked by a public bucket address (`https://pub-….r2.dev/…`
  or a custom media domain) can't be moved to or from a pool with its own bucket: those
  links would break. NuxFlow-served addresses (`/_nuxflow/media/…`) move fine.
- Whether two places share a bucket is tested, not assumed: the move writes a small marker
  file on one side and looks for it on the other. So a file is never "copied" onto itself
  and then deleted.
- As a further safety net, every D1 database keeps 30 days of history
  ([Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/)), so the
  old database can be restored to a moment before the move if ever needed.

## Known limits

- "Set your password" and sign-in emails for sites in a pool are sent with the
  platform's branding, not the site's.
- The daily AI credit cap (Super Admin → Platform) is counted separately in each pool.

## Pool Capacity & Draining

Under **Super Admin → Pools**, operators can set:
- **Draining:** Skips the pool for new hosted sign-ups while keeping existing sites running.
- **Max sites:** Soft cap on new sign-ups routed to the pool; when reached, new sign-ups fall back to another healthy pool with capacity.

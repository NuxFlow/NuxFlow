# Security

This page documents the specific algorithms, libraries, and design decisions NuxFlow uses to protect user data and resist common attack classes. The intent is transparency: security that cannot be examined cannot be trusted.

---

## Password Hashing

NuxFlow uses **Argon2id** — the winner of the Password Hashing Competition (2015) and the OWASP 2024 **first-choice** recommendation for new systems.

### Parameters

| Parameter | Value | What it means |
|---|---|---|
| Algorithm | Argon2id | Combines data-dependent (Argon2d) and data-independent (Argon2i) memory access, resisting both GPU brute-force and side-channel attacks |
| Memory cost | 19,456 KiB (~19 MiB) | An attacker cracking a stolen database needs ~19 MB of RAM *per guess* — makes large GPU farms and ASICs economically impractical |
| Time cost | 2 iterations | Two passes over the memory block |
| Parallelism | 1 thread | Single-threaded; tuned for edge runtime constraints |
| Output | 256 bits (32 bytes) | PHC-encoded string: `$argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>` |
| Salt | 128-bit random per hash | `crypto.getRandomValues()` — unique per password, prevents rainbow table attacks |

These parameters exceed OWASP's minimum recommendation (m=19456 KiB, t=2, p=1) and are calibrated against NIST SP 800-63B guidance.

### Implementation

Argon2id hashing runs directly in the main Worker (`apps/nuxflow/server/utils/argon2.ts`), using [`@noble/hashes`](https://github.com/paulmillr/noble-hashes)'s pure TypeScript/JavaScript Argon2id (audited, zero dependencies, no WebAssembly). An earlier version ran in a separate, dedicated `nuxflow-argon2` Cloudflare Worker exposed via a service binding, using a WebAssembly binary from the `argon2-browser` npm package; both of those have since been replaced. The WASM library was dropped because the package had been unmaintained since 2022 and its build step depended on reverse-engineering its minified Emscripten export names. The separate Worker was dropped once benchmarking showed the pure-TS implementation costs ~150-175ms per hash — comfortably inside the Workers Paid plan's CPU budget (30s default) — and Cloudflare confirmed CPU time pools across a service-binding call rather than getting an independent budget, so the isolation bought nothing on the Paid plan NuxFlow now requires as a baseline. Both switches are transparent to stored hashes: every implementation produces the same public, implementation-independent [PHC string format](https://github.com/P-H-C/phc-string-format/blob/master/phc-sf-spec.md) (`$argon2id$v=19$m=19456,t=2,p=1$<salt>$<hash>`), so no data migration was ever needed.

Because hashing now runs identically in `wrangler dev` and production, a production `$argon2id$` password hash verifies locally exactly as it does in production — no separate dev worker, no fallback algorithm, no hash-portability caveat.

---

## Session Management

Sessions are handled directly by the [Better Auth](https://www.better-auth.com/) v1.7.x package (there is no Nuxt auth module in this codebase — the client and server integration are hand-rolled directly on top of `better-auth`).

- Sessions are stored in the database (`sessions` table) and referenced by an opaque token in a `HttpOnly; Secure; SameSite=Lax` cookie — the token is never readable by JavaScript running on the page
- Session tokens are generated with `crypto.getRandomValues()` — cryptographically random
- Sessions expire and are rotated on activity; the rotation window is configurable
- OAuth sessions (Google, GitHub) follow the same session model — the provider token is stored in the `accounts` table but is not exposed to the frontend

### Signing in across several sites

Accounts are global, and each site's admins can add their own scripts to their own pages. With more than one site, sign-in therefore happens on a dedicated **sign-in domain** (`NUXT_PUBLIC_ACCOUNTS_URL`) that never renders any site's content or code — passwords, reset links, passkeys, OAuth callbacks and account-wide actions (deleting the account, exporting its data) exist only there. Better Auth's endpoints are not served on site domains at all.

A site's own domain gets a **site session** through a one-time-code handoff, the same shape as an OAuth authorization code:

- The site sets a short-lived `__Host-` prefixed `state` cookie (so a site on a sibling subdomain can't plant it) and sends the browser to the sign-in domain's `/authorize`.
- Once the person is signed in there, the server stores a single-use code (hashed, valid ~60 seconds) bound to the person, the site and their sign-in session, and sends the browser to a callback URL built from the site's **stored** domain — never from the request.
- The site's callback checks `state` against its cookie (so a code can't be pushed into someone else's browser), consumes the code server-side, and sets a `__Host-` prefixed, `HttpOnly` cookie valid on that site only.
- A site that isn't one of the person's own gets an explicit "Continue to …" click first, so no site can learn who a visitor is by silently redirecting them through the sign-in domain.

Site sessions are children of the sign-in session: signing out (on any site or on the sign-in domain), a password reset, or deleting the account ends every site session at once. A stolen site-session cookie reaches that one site only, and never the account itself. The sign-in domain sends `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, `Cache-Control: no-store` and `noindex`, and even on a single-site install custom site code is never injected into the sign-in, reset or account pages.

---

## Sensitive Settings Encryption

API keys, email provider keys, payment provider secrets, and other sensitive settings stored in the `site_settings` table are encrypted at rest using **AES-256-GCM** before writing to D1.

- The encryption key is derived from `NUXT_BETTER_AUTH_SECRET` using the Web Crypto API (`globalThis.crypto.subtle`)
- Each encrypted value includes a unique 96-bit IV and a 128-bit authentication tag — tampering with the ciphertext causes decryption to fail rather than returning corrupt plaintext
- Decryption happens server-side only at the moment the value is needed; the plaintext is never cached or logged
- Keys listed in `SENSITIVE_SETTING_KEYS` are encrypted automatically by `resolveSetting()` / `saveSetting()` — there is no per-caller opt-in

---

## Plugin Security

Third-party dynamic plugins have both a server component (`src/server.ts`) and a client component (`src/client.ts`, rendering Canvas blocks). The security model has four layers. Signing proves the code wasn't tampered with in transit. Isolation constrains what it can do once it runs, on the server and in the browser. Approved capabilities are the only doors out of the server sandbox.

### Code Signing (ML-DSA-87)

Every plugin bundle must be signed with the author's ML-DSA-87 private key before it can be installed. ML-DSA (FIPS 204) is the US standard post-quantum signature scheme, and 87 is its strongest setting, the one the NSA's CNSA 2.0 suite requires. NuxFlow used Ed25519 until December 2026, when the NSA's post-quantum advisory listed EdDSA among the algorithms to move off; Ed25519 keys and signatures are no longer accepted. The starter-site catalog is signed the same way. NuxFlow verifies the signature:
- **On install** — the server rejects the bundle if the signature does not match the author's registered public key or if any SHA-256 checksum is wrong
- **Before running** — the code read from KV is checked against the signed checksums before a plugin Worker is loaded from it, preventing silent tampering after installation

The signature covers every part of a plugin — server code, client code, block-definition metadata (`blocks.json`) and its requested permissions and settings form — so nothing in a deployment is unsigned, even the parts that are just data, and no one can add a permission to a signed plugin. Authors generate their keypair with `nuxflow plugin keygen`. The private key never leaves the author's machine. Only the public key is embedded in `nuxflow.plugin.json` and registered on the site at install time.

Signing proves authorship and integrity, not intent — it doesn't stop a legitimately-signed author (or a compromised copy of their tooling) from shipping code that does something malicious. That's what the two isolation layers below are for.

### Server Isolation

Each plugin's server module runs inside its own Cloudflare Worker isolate, spawned via the Dynamic Workers API (`WorkerLoader`). Isolates share no memory with the main NuxFlow Worker or with each other. A misbehaving plugin cannot read the main app's memory, environment variables, or database connection — none of the Worker's bindings (D1, KV, R2, AI) or secrets are ever passed to it.

### Capabilities (what a plugin can do, and only after approval)

Instead of raw access, a plugin gets one object, `env.NUXFLOW`: a Workers RPC stub of a NuxFlow-owned entrypoint (`ctx.exports.NuxflowPluginHost`), created with props naming the site, the plugin and the permissions an admin approved. Only NuxFlow can read or set those props, so every call is checked against the approved permissions and scoped to that site and plugin on NuxFlow's side; plugin code can't widen it. The available capabilities are narrow, host-implemented operations: the plugin's own key-value storage (size-capped), read-only access to published public content, creating drafts (never publishing), text generation counted against the site's AI limits, rate-limited admin notifications, and event hooks. Errors from NuxFlow come back to the plugin as plain messages with no internal detail attached.

Network access stays off unless the plugin has `network:<host>` permissions. Then `globalOutbound` is a NuxFlow gateway (`NuxflowPluginEgress`) that only lets through `https://` requests on port 443 to the approved hosts. It refuses private and loopback addresses and the site's own and sign-in addresses, and hands redirects back to the plugin rather than following them.

Permissions are declared in the signed manifest, shown to an admin in plain words, and granted only when a signed-in admin enables the plugin with exactly that list. API keys can install and update plugins but never enable them. An update that asks for anything new switches the plugin off until an admin approves again, and a restore from backup always comes back disabled with nothing granted. Identity (`user:read`) is a user id and role header set by NuxFlow, never the session or cookies, and is withheld from cross-site unsafe requests.

### Client Isolation (iframe sandbox)

A plugin's `src/client.ts` never executes in the main app, the admin dashboard, or anywhere with access to a real session — not even in the Canvas editor's own live preview. Every rendered block instance runs inside its own `<iframe sandbox="allow-scripts">`, deliberately without `allow-same-origin`. That gives the iframe an opaque origin: no cookies, no `localStorage`, and any `fetch()` it makes — including to the plugin's own server routes — goes out as a credential-less, cross-origin request even though it's hitting the same domain. The only channel out is `postMessage`, and it's narrow by design: the current block's field values go in, the rendered height comes back out for auto-sizing. There's no path from inside that frame back to the page that embeds it.

Block metadata (name, icon, field schema — what the Canvas block picker and settings panel need) is deliberately kept separate from this, in `blocks.json`, precisely so it never has to execute: the picker needs to know what blocks exist before any instance is ever rendered, so that information is read as plain JSON rather than captured by running untrusted code just to ask it.

---

## Input Validation

All API endpoints validate request bodies and query parameters against **Zod** schemas before touching any business logic. Validation failures return structured 422 responses. There is no hand-written string parsing of user input.

Database queries use **Drizzle ORM** with parameterized statements throughout — there is no string concatenation of SQL. D1's prepared statement API enforces parameterization at the protocol level.

---

## SSRF and Archive Safety

Two utility functions, in `server/utils/ssrf.ts` and `server/utils/zip-validate.ts`, protect endpoints that fetch external URLs or process uploaded archives:

**`isSafeUrl(url)`** — blocks Server-Side Request Forgery by refusing URLs that resolve to:
- Private IPv4 ranges (`10.x`, `172.16–31.x`, `192.168.x`)
- Loopback addresses (`127.x`, `::1`)
- Link-local addresses (`169.254.x`, `fe80::`)
- Reserved hostnames (`localhost`, `.local`, `.internal`)
- Non-HTTP(S) schemes (`file://`, `ftp://`, etc.)

**`validateZipArchive(data, maxUncompressedSize)`** — inspects the ZIP central directory without decompressing and rejects:
- **Zip Slip** attacks — any entry whose path contains `..` or an absolute path
- **Zip Bombs** — archives whose total uncompressed size exceeds the configured limit (returns HTTP 413)

Both functions are called by the plugin installer, theme importer, and any other handler that processes external content.

---

## Rate Limiting

`rateLimit(event, opts)` in `server/utils/rate-limit.ts` counts requests per site and IP address:

1. **D1 atomic upsert** — one `INSERT … ON CONFLICT DO UPDATE … RETURNING` per request, so concurrent requests across every Worker isolate share one exact counter (no read-then-write race).
2. **Isolate-level block cache** — once a key is over its limit, that isolate rejects it without a database call until the window resets. It only ever holds keys D1 has already confirmed as blocked, so it can't under-count.

Auth endpoints (sign-in, registration, password reset) apply rate limits by IP address and email address independently, making credential-stuffing attacks significantly more expensive. Better Auth's own `/api/auth/sign-up/email` and `/api/auth/send-verification-email` aren't reachable from outside at all: registration goes through NuxFlow's own route. Password guesses on a protected page are limited per page as well as per visitor, so spreading them over many addresses doesn't help. Public endpoints that cost real resources are limited too: comments and form submissions (10 a minute), "Listen to this article" (10 a minute), smart search (60 a minute), each plugin's routes (120 a minute per visitor), event bookings and pass purchases (5 a minute), emailed links to someone's bookings (3 a minute), and following a booking link (20 a minute).

---

## Guest bookings and class passes

Visitors book and buy without an account, so an email address is their identity. Typing an address must never be enough to spend or see what belongs to it:

- **Spending pass credits needs an emailed link**, signed with an HMAC of the booking's id. A booking that uses a pass does nothing until that link is used.
- **`/booking/my` needs an emailed link too**, signed over the site, the address and an expiry date, and valid for 7 days. Asking for one answers the same whether or not the address has bookings.
- **Links only act after a button press**, because mail scanners open links.
- **Payments are confirmed by Stripe's signed webhook**, never by the browser returning from checkout. Delivering the same webhook twice can't grant a place or credits twice.
- **Places can't be sold twice.** Whether a seat fits is decided in one SQL statement, including places held during checkout. A payment that lands after its place has gone is refunded.

---

## Team vs members

Accounts are shared across every site on a deployment, so a site's roles decide what someone can do there. **Team** roles (viewer, author, editor, admin, super admin) can use the admin area. **Member** is for visitors: public sign-up, joining from the accounts domain, and paid memberships. Members can read members-only content and manage their own account, nothing more.

- `requireAuth` (and so `requireRole`) refuses members at every level. Only routes about the caller's own data (notifications, push, notification preferences, their post-by-email address) use `requireSiteUser`, which accepts any role.
- An API key whose owner is now only a member is ignored.
- The content list shows non-team callers only published, public items, so members-only, password-protected and private titles never leak through it.
- Regression tests: `tests/integration/member-admin-boundary.test.ts`.

Before October 2026 a member passed these checks, so anyone who registered on a site could list its drafts and read paid or password-protected pages by id. Never decide admin access by role rank (`member` ranks above `viewer`); use `isTeamRole()`.

---

## API Authentication

NuxFlow supports two authentication methods for server API access:

**Session cookies** — the default for browser clients; `HttpOnly; Secure` cookie set by Better Auth.

**API keys** — named bearer tokens for headless or external access. Keys are long random values, stored only as SHA-256 hashes (never plaintext) in the `api_keys` table. On each request the `Authorization: Bearer <key>` header is verified by `server/middleware/03.api-key-auth.ts`, which sets `event.context.apiKeyUserId` and `event.context.apiKeyRole` for downstream handlers. Keys can be revoked instantly from the admin dashboard. Listing content with a key needs its `read:content` scope to see drafts, and MCP's `get_content` never returns a page's password hash or preview token.

---

## Cloudflare Edge Isolation

NuxFlow runs on Cloudflare Workers, which provides several security properties at the infrastructure level that would require significant effort to replicate on a traditional server:

- **V8 isolates** — a Worker runs in a V8 isolate, separated from every other Cloudflare customer's code. An isolate is reused for many requests, and on a multi-site installation one isolate serves every site, so tenant separation comes from the application: every in-memory cache is keyed by site, and every query is scoped as described next.
- **Tenant separation in the shared database** — every site's rows live in one D1 database, tagged with a `site_id`. Every query is scoped to the current site, and the integration test suite enforces it: a server query that reads or changes a site's table without a `site_id` condition fails the tests, unless it's a reviewed, deliberately cross-site query (see [The tenant query guard](development.md#the-tenant-query-guard)).
- **No filesystem access** — Workers have no access to a filesystem; there is no path for file-based attacks.
- **Automatic TLS** — all traffic is TLS-terminated at Cloudflare's edge; there is no plaintext HTTP path in production.
- **DDoS mitigation** — Cloudflare's network-layer DDoS protection is active by default on all Workers routes at no additional cost.
- **Secret isolation** — Wrangler secrets (environment variables) are encrypted at rest by Cloudflare and are not accessible via the Workers dashboard or API after being set; they are only decrypted inside the isolate at runtime.

### Recommended zone-level protections (opt-in, not automatic)

The properties above apply automatically to every Workers deployment. The following don't — they're one-time configuration in the Cloudflare dashboard for your domain, not something NuxFlow's code can turn on for you, but worth doing on any production deployment.

Every public domain receives constant automated scanning for common vulnerabilities — requests probing for `/wp-includes/wlwmanifest.xml`, `/xmlrpc.php`, `/.git/config`, `.env`, and similar paths that don't exist on a NuxFlow site but still cost a full request cycle (SSR render + 404 lookup) if they reach the Worker. None of this is NuxFlow-specific; it's internet background noise every domain gets. Left unfiltered, a large enough burst of this traffic landing at once can still meaningfully add to request volume and D1 load during a migration or any other cold-start-sensitive window.

The recommended setup below blocks that scanner traffic precisely, at Cloudflare's edge, without any risk of blocking real visitors. Both items are on Cloudflare's free plan, under the dashboard's **Security** section (**Settings** for toggles, **Security rules** for custom rules):

1. **Cloudflare Managed Ruleset** — dash.cloudflare.com → your domain → **Security → Settings** → filter by **Web application exploits** → turn **Cloudflare managed ruleset** on (on some plans it's shown as **Always active**, with no toggle). Signature-based protection against known exploits (SQL injection, XSS, path traversal, WordPress vulnerabilities and so on), maintained by Cloudflare.
2. **A custom rule for scanner-only paths** — **Security → Security rules** → **Create rule** → **Custom rules**. Name it e.g. `Block scanner paths`, then add these conditions joined with **Or**, each with field **URI Path** and operator **contains**: `.php`, `/wp-admin`, `/wp-includes`, `/wp-content`, `/wp-json`, `xmlrpc`, `/.env`, `/.git`. Set the action to **Block** and click **Deploy**. NuxFlow serves none of these paths, so a real visitor can never match it. The free plan includes 5 custom rules; this uses one.

Both block matching requests at Cloudflare's edge, before they reach the Worker or touch D1, independent of anything the application does. NuxFlow's own protections stay in place on top: rate limits on sign-in and other sensitive endpoints, Turnstile on public forms, and the central sign-in domain on multi-site installs.

#### Why not Bot Fight Mode?

Cloudflare's free **Bot Fight Mode** is not recommended for NuxFlow, because it can't be given exceptions. It challenges anything that looks automated, and Cloudflare notes that this includes API traffic. On the free plan, WAF Skip rules and Page Rules have no effect on it, so there's no way to let legitimate automated requests through. A NuxFlow install depends on several:

- payment provider webhooks (`/api/v1/memberships/webhooks/…`)
- `nuxflow` CLI deploys and other API-key clients
- MCP clients
- feed readers and uptime monitors

A blocked webhook means a paid subscription never activates. Requests it blocks never reach the Worker, so nothing appears in NuxFlow's logs. They are listed under **Security → Analytics → Events** with the service **Bot Fight Mode**.

If you turn it on anyway, check those events after enabling it. Also re-test payments and CLI deploys.

> Empty, unlogged `403` pages ("Access to … was denied") when switching between sites on one domain are a different problem: per-hostname Custom Domain certificates. See [Pointing a domain at the Worker](multi-site.md#pointing-a-domain-at-the-worker).

On a paid plan (Pro and above), **Super Bot Fight Mode** is a reasonable alternative, because it supports Skip rules: add a Skip rule for `/api/v1/memberships/webhooks/` and for the API paths your own tools use (for example `/api/v1/` requests that carry an `Authorization` header). NuxFlow still checks the API key and rate limits on every one of those requests.

---

## Responsible Disclosure

If you discover a security vulnerability in NuxFlow, please **do not open a public GitHub issue**. Email the details privately to the maintainers as described in [SECURITY.md](../SECURITY.md). We aim to acknowledge reports within 48 hours and coordinate a fix and disclosure timeline with the reporter.

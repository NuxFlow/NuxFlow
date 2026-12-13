# Headless API reference

NuxFlow's own site is built on the same HTTP API you can use to show your content somewhere else: a mobile app, another website, a static site generator. This page lists the public, read-only endpoints. They need no key and return only **published, public** content: never drafts, members-only pages or password-protected pages.

For **writing** content from outside (an AI assistant, a script), use the MCP server with an API key. See [mcp.md](mcp.md). The admin's own `/api/v1/*` routes are made for the admin screens and need a signed-in session; apart from the content list below, they don't accept API keys.

Every request is answered for the site whose domain it's sent to: call `https://your-site.example/api/public/...`.

## Content

### `GET /api/public/pages/{path}`

One page or post by its public path, for example `/api/public/pages/about` or `/api/public/pages/es/about` for a translation. The homepage is `/api/public/pages/home`.

Returns the item's title, `content` (TipTap JSON for posts, `{ type: 'canvas', blocks }` for Canvas pages), `excerpt`, `ogImage`, SEO fields, `author` (`name`, `image`, `bio`, `website`), `terms`, `alternates` (other languages) and type-specific details (`event`, `product`, `episode`).

- `404` when nothing is published at that path.
- `301`/`302`/`308` when a redirect rule matches; `410` for a "gone" rule.
- `402` with `{ gated: true, reason, requiredTier, tiers }` for members-only content.
- `401` with `{ passwordRequired: true }` for a password-protected page.

### `GET /api/public/posts`

A listing of published items, newest first.

| Parameter | Meaning |
|---|---|
| `type` | Content type slug, such as `post`. Omitted: every type. |
| `taxonomy`, `term` | Only items with this term (sub-terms included). Send both. |
| `page`, `limit` | Paging. 10 per page by default, at most 50. |
| `sort` | `f.<field>` or `-f.<field>` for a custom number field marked filterable. |
| `f.<field>` | Filter by a filterable custom field: `f.price.min=10`, `f.colour=red`, `f.features=a,b`, `f.pets=1`. |

Each item carries its public `path`, title, excerpt, image and date.

### `GET /api/public/taxonomy/{taxonomy}` and `/api/public/taxonomy/{taxonomy}/{term}`

A taxonomy's terms (with item counts), and one term's archive (paged like `/posts`).

### `GET /api/public/events`

Upcoming events (repeating ones expanded to each date). `from`/`to` (ISO dates) for a window; `past=1` for finished ones; `limit` (at most 100) and `offset`.

### `GET /api/v1/search?q=...`

Full-text search over published, public items' titles, summaries, and full TipTap/Canvas body text. Supports `page`, `limit`, `type`, and `locale` query parameters.

## Site

### `GET /api/public/site`

The site's name, language(s), logo, colours, header settings, business details and opening hours, social profiles and which features are on.

### `GET /api/public/menus/{location}`

The menu assigned to `header`, `footer` or `sidebar`: a list of items with `label`, `url` or `slug`, `target` and `children`.

### `GET /api/public/forms/{slug}`

A live form's fields, to render it yourself. Submit answers with `POST /api/v1/forms/{slug}/submit` and a body of `{ data: { fieldName: value } }`.

### `GET /api/public/memberships`

The membership tiers on sale.

## Feeds and files

- `/feed.xml` and `/atom.xml`: the latest posts. `?taxonomy=&term=` for one term.
- `/sitemap.xml`, `/sitemap-images.xml`, `/sitemap-video.xml`, `/robots.txt`.
- `/llms.txt`, `/llms-full.txt`, and any page as Markdown at `/{path}.md` (or with `Accept: text/markdown`).
- `/events.ics`: every public event as a calendar feed.
- `/podcast.xml`: the podcast feed, when the podcast is on.

## With an API key

`GET /api/v1/content?type=page` also accepts `Authorization: Bearer <key>`. A key with the `read:content` scope lists drafts and every status (`status=`, `locale=`, `term=`, `updatedAfter=` filters). Without a key it returns what the public may see.

Authors, editors, and admins can create personal API keys under **Settings → API keys**; each key inherits its owner's role on the site and only grants the scopes you tick.

## Outgoing webhooks

To notify Zapier, Make, n8n, or your own backend when something happens on your site, configure webhooks under **Settings → Webhooks** (admins only).

Each webhook subscribes to one or more of the 13 site events (`content.published`, `content.updated`, `content.unpublished`, `form.submitted`, `comment.created`, `comment.approved`, `chat.lead`, `order.paid`, `booking.created`, `booking.cancelled`, `member.registered`, `mailing_list.subscribed`, `media.uploaded`). Deliveries send a `POST` request with a JSON payload and an `X-NuxFlow-Signature` HMAC-SHA256 header signed with the webhook's secret (shown once on creation). Use **Send test** to verify your receiver, and check each webhook's last status and error directly in the table.

Each delivery carries an `X-NuxFlow-Delivery` id. If the receiver doesn't answer, times out, or replies with HTTP 429 or a 5xx error, the same delivery (same id, freshly signed timestamp) is sent once more about two seconds later, so a receiver should skip an id it has already handled. Other 4xx answers aren't retried. Each webhook's card lists its last 20 deliveries (time, event, HTTP status or error, and whether it was tried twice). The payloads themselves aren't kept, so a delivery can't be resent later.

## Calling from a browser on another domain

All `/api/public/**` endpoints send `Access-Control-Allow-Origin: *` for read-only `GET`, `HEAD`, and `OPTIONS` requests (without credentials), so headless frontends, static sites, and embeds on another domain can fetch public content directly from the browser.

## Caching

Public responses are cached at Cloudflare's edge and cleared when content changes, usually within a minute. Members-only and password-protected responses are never cached.

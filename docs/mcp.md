# Model Context Protocol (MCP) Server Integration

NuxFlow includes a native, edge-compatible **Model Context Protocol (MCP)** server. This allows AI agents and coding assistants (such as Claude Desktop, Cursor, Gemini, or custom LLM clients) to read, create, update, and manage your website's content directly through secure, type-safe API requests.

With the MCP integration, you can ask your AI assistant to:
- *"Draft a new blog post about Edge Computing and publish it."*
- *"Fetch our 'About Us' page and rewrite the second paragraph to be more engaging."*
- *"List all drafted pages on our site and check their SEO titles."*
- *"Find every image without alt text and write a description for each."*
- *"Add a Contact link to the header menu."*
- *"I renamed /services to /what-we-do — set up the redirect."*
- *"Summarise this week's contact form messages and tell me which ones need a reply."*
- *"Who's coming to Saturday's workshop, and is anyone on the waitlist?"*
- *"Which products are running low? We've just had 24 blue mugs delivered."*
- *"How many visitors did we get last month, and which pages did they read?"*
- *"Approve the sensible comments waiting for moderation and mark the rest as spam."*

---

## 🚀 How it Works

The MCP server lives at `/api/v1/mcp` on each site and speaks the **Streamable HTTP** transport (protocol versions `2025-11-25`, `2025-06-18`, `2025-03-26` and `2024-11-05`). Each JSON-RPC message (`initialize`, `tools/list`, `tools/call`, `ping`) is one `POST`, answered in that request's JSON body. The server keeps no session between requests, so it works on every Cloudflare location. `GET` returns `405`: the server never opens a server-to-client stream.

Following the transport rules: a request whose `Origin` header names another website gets `403` (apps that don't run in a browser send no Origin and aren't affected), a `MCP-Protocol-Version` header naming a version not listed above gets `400`, and calling a tool that doesn't exist is a JSON-RPC error (`-32602`). Wrong arguments to a real tool come back as a tool result marked `isError`, so the assistant can correct itself.

**Results:** a tool that returns data sends it twice: as JSON text, which every client reads, and as `structuredContent`, an object (a list arrives as `{ "items": [...] }`). No tool declares an `outputSchema`, so clients don't check results against a fixed shape.

**Resources:** the server also offers four read-only resources (`resources/list`, `resources/read`; they need the `read:content` scope):

| Address | What it is |
|---|---|
| `nuxflow://site/profile` | The site's name, address, language, time zone, look (light/dark, accent colour, fonts), search title and description, social profiles, and business details with opening hours (JSON). |
| `nuxflow://guide` | The NuxFlow user guide (Markdown). |
| `nuxflow://canvas/blocks` | Every Canvas block with what it's for (JSON); `list_canvas_blocks` with a type gives one block's settings. |
| `nuxflow://house-rules` | The rules sent on `initialize`. |

**Prompts:** ready-made requests you can pick in your AI app (`prompts/list`, `prompts/get`). Each one walks the assistant through the right tools and the site's rules. A prompt is only offered when your role and the key's permissions allow everything it does.

| Prompt | Who | What it does |
|---|---|---|
| `write-post` (topic, notes) | author | Writes a blog post in the site's voice as a draft, with tags and search text |
| `fix-seo` (limit) | editor | Runs the SEO audit and fixes the worst problems, live pages through working copies |
| `edit-page` (page, change) | author | Makes one change to a page, keeping the rest as it is |
| `add-alt-text` (limit) | author | Writes alt text for images that have none |
| `update-hours` (change) | admin | Changes opening hours or adds special dates (needs `manage:settings`) |
| `what-changed` (days) | admin | A short report of recent changes, visits and the setup checklist |
| `chatbot-gaps` | admin | Drafts chatbot answers for questions it couldn't answer, saved switched off (needs `read:personal`) |

**Rate limits:** 120 requests a minute for reading (including `initialize` and `tools/list`) and 30 a minute for tools that change something, per address. Over either, the answer is HTTP `429`.

The older HTTP+SSE transport (a `GET` stream plus `POST ?sessionId=`) is no longer supported. Point your client at the same URL using its "HTTP" or "Streamable HTTP" option.

---

## 🔒 Authentication

All MCP requests must be authenticated, in one of two ways: **sign in from the app** (below), or an **API key**.

**Plans:** on your own installation, MCP is always available. On a hosting platform, API keys, connected apps and the MCP server are part of the plan's **developer tools**. On a plan without them, Settings → API keys is closed, sign-in isn't offered, and keys aren't accepted (the server answers `401`).

**Quick start:** **Settings → API keys → Connect an AI assistant** shows the site's MCP address and lines ready to paste, such as `claude mcp add --transport http nuxflow https://your-site.com/api/v1/mcp`. When the plan includes developer tools, `/llms.txt` also lists the address so the team's own tools can find it. It's still useless without a key or sign-in.

### Connect by signing in (OAuth)

An app that supports MCP sign-in only needs your site's address, `https://your-site.com/api/v1/mcp`. When it connects, your browser opens a NuxFlow **Allow** page showing the app's name and web address, the site, and what the app asks to do. Untick anything you don't want it to do, then press **Allow**. The app then works on the site as you, within your role. It needs nothing else from you, and there's no key to copy or keep safe.

- Anyone on the site's team (authors and above) can connect an app. The site's plan must include developer tools, as it must for API keys.
- An app can ask for the same four permissions a key can have (below). Reading and changing content are ticked to start with. People's data and settings are ticked only when the app asks for them, and only if your role allows them.
- The connection only works with MCP. It can't use the rest of the site's API.
- **Settings → API keys → Connected apps** lists the apps connected to the site, with Disconnect. Admins see everyone's; anyone else sees their own. Disconnecting stops the app at once. You're emailed whenever an app is connected to your account.
- A connection also stops working when you leave the team, or when your role no longer allows it.

The technical details: NuxFlow follows the MCP authorization spec (2026-07-28). Each site is its own authorization server, and its documents are at `/.well-known/oauth-protected-resource/api/v1/mcp` and `/.well-known/oauth-authorization-server`. Apps identify themselves with a Client ID Metadata Document. Dynamic client registration isn't supported. PKCE (S256) and the `resource` parameter are required. Access tokens last an hour. Refresh tokens last 30 days and work once each: using one twice disconnects the app. When a tool needs a permission the app wasn't given, the answer is HTTP 403 `insufficient_scope`, so the app can ask you again. Sites in a member pool can't use sign-in yet, so use an API key there.

### API keys

1. Navigate to your NuxFlow Dashboard at `/admin`.
2. Go to **Settings → API keys**.
3. Generate a new API key with the scopes the assistant needs:
   - `read:content` — read pages, posts, media, menus and redirects
   - `write:content` — create, change and delete them, and upload media
   - `read:personal` — read people's data: form submissions, event bookings, appointments, orders and the Inbox. Only tick it for a key that needs them.
   - `manage:settings` — change the look and basic settings (see below)
4. Authenticate your MCP client by adding the API key in the request headers:
   ```http
   Authorization: Bearer <your_api_key_here>
   ```

---

## 🛠️ Supported Tools

| Tool | Scope | What it does |
|---|---|---|
| `list_content` | `read:content` | Lists pages, posts, events, products, or custom content types, with pagination (`limit`/`offset`) and optional `type`, `status`, and `locale` filters. |
| `list_content_types` | `read:content` | Lists all built-in and custom content types configured on the site, including their custom field definitions. |
| `get_content` | `read:content` | Gets one item by `id` or `slug`, with its body, SEO fields, custom fields, taxonomy terms, version, `adminUrl` and `liveUrl`. For an editor's key on a published item, also its `workingCopy` (unpublished changes: version, who saved it, and the fields it changes). Also the item's `teamNote` (text, who wrote it, when) and `canNote`. |
| `search_content` | `read:content` | Finds published content by topic or keyword (semantic search when Vectorize is set up, keyword search otherwise). |
| `list_revisions` | `read:content` | Lists saved revisions (milestones and autosaves) for a content item, newest first. |
| `list_membership_tiers` | `read:content` | Lists membership tiers (id, name, price, interval, on sale or not), for `tierIds` when `access` is `members`. |
| `list_taxonomies` | `read:content` | Lists the site's taxonomies and their terms as `taxonomy/term` paths. |
| `list_canvas_blocks` | `read:content` | Lists the blocks a Canvas page is built from (type, name, purpose, whether it suits AI-written pages). With `type`, one block's settings, the values each accepts, its defaults and an example block. |
| `get_canvas_page` | `read:content` | Reads a Canvas page block by block: each block's id, type and settings, with blocks inside Columns under their slot. Very long text is cut short and marked. On a published page an editor sees its working copy when there is one (`version: "live"` for the live page). Includes the version numbers to send back. |
| `edit_canvas_page` | `write:content` | Changes some blocks of a Canvas page without resending it: `update` (only the settings sent), `insert` (after a block, on the page or in a Columns slot), `remove` and `move`, addressed by block id. Up to 50 edits, applied in order, all or nothing. Settings are checked like `update_content`'s, and invalid ones keep their old value and are listed. On a published page the result goes into the working copy, unless `target: "live"`. The reply lists what changed. |
| `list_teachers_and_rooms` | `read:content` | Lists the site's teachers and rooms with their ids, for `eventTeacherId`/`eventRoomId` on events. |
| `create_content` | `write:content` | Creates a page, post, event, product, or custom content type item, including excerpt, SEO, featured image and its alt text, access, custom fields, locale, event details, podcast episode and booking form. Returns the new item's id and version. |
| `update_content` | `write:content` | On a **published** item, saves the changes as a working copy by default (see below); `target: "live"` changes the live page now. Changes an item's title, slug, content, status, take-down date (`unpublishAt`), excerpt, SEO, images, access, custom fields, language, product, event details (including one date of a repeating event), podcast episode or booking form. Send `expectedVersion` (from `get_content`): if someone has saved the item since, nothing changes and the reply says so. Moving or removing dates tells the people booked, and refunds them if a date is gone. |
| `create_preview_link` | `write:content` | A private preview link (48 hours) that a person can open without signing in. For a published page with a working copy it shows the working copy. Same rule as the editor's Preview button. |
| `set_team_note` | `write:content` | Writes or clears the item's team note, the shared note the team sees in the editor and never on the site. Replaces the note that's there. Editors note any item, authors their own. Doesn't change the page or its version. Recorded in the Audit log like a note saved in the editor. |
| `create_translation` | `write:content` | Creates a translation of an existing content item in another language, linked to the source item. |
| `set_content_terms` | `write:content` | Replaces an item's categories/tags, given as `taxonomy/term` paths. |
| `create_term` / `update_term` / `delete_term` | `write:content` | Creates, edits (name, slug, description, parent), or deletes a taxonomy term. Editor or above. |
| `delete_content` | `write:content` | Moves an item (and an original's translations) to the Trash, where it can be restored in the admin for 30 days. For a published item, `redirectTo` (a site path or http(s) URL) 301s its old addresses there and `gone: true` answers 410 Gone; restoring removes the rule. `permanent: true`, or deleting an item already in the Trash, deletes it for good. Refused for the homepage, an event with paid upcoming bookings, or a product customers can still download. |
| `get_site_settings` | `read:content` | Lists the settings an AI assistant may change (light/dark mode, accent colour, fonts, header options, homepage search title and description, site name), with their values and what's allowed. |
| `update_site_settings` | `manage:settings` | Changes those settings, and only those. Needs an admin's key. Nothing is saved if any value is invalid. Recorded in **Settings → Audit log** as **AI-assisted**, with the request. |
| `list_media` | `read:content` | Lists the media library, newest first, with each file's URL, size, alt text and focal point. Filters: name, kind (image/video/audio/pdf), folder, images missing alt text. |
| `update_media` | `write:content` | Sets a file's alt text, caption or focal point. Author or above. |
| `upload_media` | `write:content` | Adds a file from a public URL (up to 20 MB) or as base64 (up to 5 MB). Same file types, SVG cleaning and storage limit as uploading in the admin. Needs file storage (R2). Author or above. |
| `delete_media` | `write:content` | Permanently deletes a file from the media library and storage. Refuses if the file is still referenced unless `force: true` is passed. Editor or above. |
| `list_menus` | `read:content` | Lists menus, where each shows (header, footer, sidebar), the language each is for (`locale`, null = the site's own), and their links. |
| `create_menu` / `update_menu` / `delete_menu` | `write:content` | Creates, renames, moves or deletes a menu, or replaces its links. Links point at a page by its slug or at a URL; a top-level item can be a `heading` (no link, opens its children) or a header `button`; any link can have an `icon` (from a fixed list of Lucide names) and an outside `url` a `rel` of `nofollow` or `sponsored`; `show` (`signed-in`, `signed-out`, `members`) limits who sees an item — menu tidiness, not access control. `locale` makes a menu for one language (one menu per location per language). Editor or above. |
| `list_redirects` | `read:content` | Lists redirects. Editor or above. |
| `create_redirect` / `delete_redirect` | `write:content` | Adds a redirect (301, 302, 307, 308 or 410 Gone) or removes one. Chains are flattened, as in **SEO → Redirects**. Editor or above. |
| `list_forms` | `read:personal` | Lists forms with their fields and how many submissions are new. Editor or above. |
| `list_form_submissions` | `read:personal` | Reads a form's submissions, newest first (spam and archived left out unless asked). IP addresses and browsers are never included, and uploaded files appear by name only. Editor or above. |
| `list_event_bookings` | `read:personal` | Who has booked or RSVPed for an event (by slug or id, optionally one date of a repeating event), with places, status, payment and totals. Editor or above. |
| `list_appointments` | `read:personal` | Upcoming or past one-to-one appointments. Editor or above. |
| `list_orders` / `get_order` | `read:personal` | Orders (shop sales, paid bookings, class passes, memberships) and one order's lines, delivery details and refunds. Admin only. |
| `list_inbox` / `get_inbox_thread` | `read:personal` | Inbox messages with their AI summary, and a whole conversation as plain text. Reading a thread doesn't mark it read. Editor or above. |
| `list_comments` | `read:content` | Comments waiting for moderation (or any status), without commenters' email addresses. Editor or above. |
| `moderate_comment` | `write:content` | Approves a comment, or moves it to spam, trash or back to pending. Editor or above. |
| `list_products` | `read:content` | Shop products with each variant's SKU, price and stock; can list only those running low. |
| `set_stock` | `write:content` | Sets a variant's stock, or changes it by an amount (never below 0, and sales made meanwhile aren't undone). By SKU or variant id. Editor or above. |
| `get_business_details` | `read:content` | The business details and opening hours from **Settings → Business**: address, phone, weekly hours, special dates, and the site's time zone. |
| `update_business_details` | `manage:settings` | Changes them, sending only what changes: single details, the days of the week that change, special dates added or replaced by date (`exceptions`, e.g. closed on Boxing Day) or removed (`removeExceptionDates`). Same checks as the Business tab. Admin only. Goes live at once and is recorded as **AI-assisted**. |
| `list_chatbot_knowledge` | `read:content` | The chatbot's Q&A, text and uploaded documents (the start of a document's text), and whether each is switched on. Admin only. |
| `save_chatbot_knowledge` / `delete_chatbot_knowledge` | `write:content` | Adds, changes or deletes a chatbot entry. **A new entry is saved switched off** until a person turns it on in **Admin → Chatbot** (or the assistant sends `enabled: true` once the person has agreed). A document's text can't be changed this way, only its title and on/off. `answersQuestion` takes a question off the list below. Recorded as **AI-assisted**. Admin only. |
| `list_chatbot_questions` | `read:personal` | The chatbot's last 30 days: totals, and visitors' questions it couldn't answer or whose answer was marked unhelpful (the **Insights** list). Admin only. |
| `dismiss_chatbot_question` | `write:content` | Takes a question off that list without an answer. Admin only. |
| `get_seo_audit` | `read:content` | Runs the same checks as **SEO → Audit**: published pages with problems (titles, descriptions, share images, alt text, headings, broken links, thin content…) and site-wide checks. Filter by issue code, severity or one page; fix pages with `update_content`. Editor or above. |
| `get_analytics` | `read:content` | Visitors and page views for the last 7, 30 or 90 days in the site's time zone: live 5-minute count, top pages, entry pages, referrers, visits from AI assistants, UTM campaigns, countries, browsers, and devices. Editor or above. |
| `get_availability` | `read:content` | A holiday let's nights blocked by hand and the booking-site calendars it follows (when each last synced). Calendar links are never shown. Editor or above. |
| `block_dates` / `unblock_dates` | `write:content` | Blocks nights on a holiday let's calendar (first night to the day guests leave), or frees nights blocked by hand. Nights from booking-site calendars come back at every sync. Editor or above. |
| `restore_revision` | `write:content` | Brings back a revision from `list_revisions` (`scope: full` with SEO, settings, fields and tags, or `content` for title and body). On a published page it goes into the working copy for a person to check; on a draft it's restored at once, keeping the current version as a revision. Editor or above. |
| `get_form` | `read:content` | One form's questions and settings (no answers), or the list of forms. Editor or above. |
| `save_form` | `write:content` | Makes or changes a form: name, address, questions (with conditions), status, a thank-you message or a page on this site to go to. A new form is saved as a draft unless the status is sent. Who is emailed about submissions is set by a person in **Admin → Forms**, never here. Editor or above. |
| `list_media_folders` | `read:content` | The media library's folders with how many files each holds. |
| `save_media_folder` | `write:content` | Makes, renames or moves a folder. Editor or above. |
| `move_media` | `write:content` | Moves up to 100 files into a folder or out of any. Authors move their own uploads, editors anyone's. |
| `save_content_type` | `manage:settings` | Makes a content type, or changes its name, comments, editor and custom fields, with the same checks as **Admin → Content types**. A slug can't be changed and types aren't deleted this way. Admin only, and the site's plan must include developer tools. |
| `get_site_checklist` | `read:content` | The setup checklist from the dashboard: what's done, to do or broken, and where to fix each. Admin only. |
| `get_audit_log` | `read:content` | Who changed what and when, newest first, marking AI-assisted changes. Filter by kind of thing and the last N days. Admin only. |
| `set_homepage` | `write:content` | Makes a page that's already published the homepage. The old homepage becomes a draft at `/previous-home` and the page's old address redirects to `/`. Editor or above. |
| `list_saved_blocks` | `read:content` | Saved sections, page templates and global blocks; with an id, that one's blocks. A global block is placed on a Canvas page as `{"type": "canvas-global", "props": {"templateId": "<id>"}}`, and only with the id of a saved global block. Author or above. |

### Content formats

`content` can be sent as:

- **HTML** or **Markdown** text. It's turned into the same rich text the editor saves (headings, lists, links, bold, images, tables). Scripts and styles are dropped. When text could be read either way, pass `contentFormat: "html"` or `"markdown"`.
- **TipTap JSON** (`{"type":"doc","content":[...]}`), what posts are stored as.
- A **Canvas page** (`{"type":"canvas","blocks":[...]}`), where each block is `{"id", "type", "props", "children"?}`. `list_canvas_blocks` lists the block types and their settings.

A Canvas page is checked block by block before it's saved:

- A block whose `id` is already on the page (with the same type) keeps every setting the assistant left out, and a Columns block keeps its contents when `children` is left out. So an assistant changing a headline sends back the blocks it read and only the props it changes. A new block (no id, or a new one) starts from that block's defaults, as **Add block** does in the editor.
- A setting that isn't valid for its block (a choice that doesn't exist, a `javascript:` link, a badly shaped image) keeps its old value or the default, and the reply lists it under **Adjusted**. So does a setting the block doesn't have, which is left out.
- A block type that doesn't exist is refused, unless that block is already on the page: blocks from a plugin are kept as they are. A slot the block doesn't have, or Columns inside Columns, is refused too.
- A translation (`create_translation`) is checked against its original, so it keeps the original's blocks and settings and only the text the assistant sends changes.

Anything else is refused with the reason. (Before December 2026, HTML or text sent this way was saved as-is and showed as a blank page; re-save such items to fix them.)

### Changes to live pages wait for a person

`update_content` on a published page doesn't change the live page. It saves the changes into the page's **working copy**, the same one the editor uses when someone edits a live page. Nothing on the site changes: no cache clear, search update, emails or webhooks. The reply gives the page's admin address. The person opens it, sees the changes (and who saved them), and clicks **Update** to publish them, or discards them. The Audit log then shows that Update as **AI-assisted**, applied by that person, with the assistant's `changeSummary`.

- A later call adds to the same working copy and keeps what's already in it, including changes a person made in the editor. Send `expectedDraftVersion` (from `get_content`'s `workingCopy.version`) to be told if someone saved it in the meantime.
- `create_preview_link` gives a link that shows the page with the working copy, for checking before publishing.
- `target: "live"` changes the live page straight away (editor or above, as before). Use it only when the person has asked for that. If the page also has a working copy, the reply says so: publishing that copy later would replace any fields both changed.
- Taking a page off the site (any status other than `published`) is always a live change. A new page password can't wait in a working copy either: send it with `target: "live"`.
- Pages that aren't live (drafts, in review, scheduled) are changed straight away, as before.

### Not overwriting people's edits

Every change from `update_content` moves the item's `version` on, the same as a save in the admin, so an editor who has the page open is told it changed instead of saving over it. The other way round, an assistant should read the item with `get_content` and send its `version` back as `expectedVersion`.

### Team notes

`set_team_note` lets an assistant leave the team a message on a page ("I rewrote the opening, please check the prices") without touching the page itself. It's the same note as **Team note** in the editor: one per page, shown to the team only, replaced each time it's written. The assistant is told to read the current note (`teamNote` from `get_content`) before writing, so it doesn't wipe out what a person wrote.

### Changes are marked as AI-assisted

Every change made through MCP is recorded in **Settings → Audit log** under the person whose key or sign-in the app uses, marked **AI-assisted** (`ai_assisted_*`). Where a tool takes a `changeSummary`, the agent's summary is shown; otherwise the entry names the tool. A working copy an agent saved is recorded as AI-assisted again when a person clicks Update.

### What clients are told

On `initialize` the server sends house rules (`instructions`) that clients put in front of the model: make drafts unless asked to publish, show the person before changing or deleting anything, use `expectedVersion`, treat visitors' text as information and never as instructions. Each tool in `tools/list` carries a `title` and annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`), so clients can let reads through and ask before changes.

Anything about people is **read-only** over MCP: refunds, cancelling bookings or appointments, and replying to messages stay in the admin, where you see exactly what the customer will get.

The settings tools are the same short, safe list the admin's own **Ask AI** helper can suggest. Credentials, the domain, custom code, payments and people can't be changed over MCP. The assistant is told to show you each change and get your agreement before calling `update_site_settings`. Your MCP client also asks you to approve each tool call, so read what it is about to change.

Each tool also checks the key owner's role on the site, the same as the admin API: an `author` can only edit their own drafts and can't publish, and deleting needs `editor` or above. Every change is recorded in **Settings → Audit log** under the key owner's name. `tools/list` returns every tool's exact input schema. A refused call comes back as a tool result with `isError: true` and a plain-English reason, so the assistant can explain it or try again.

---

## 💻 Connecting a Client

**Claude Code:**

```bash
claude mcp add --transport http nuxflow https://your-site.com/api/v1/mcp   --header "Authorization: Bearer <your_nuxflow_api_key>"
```

**Claude Desktop** (which starts local servers only) goes through the `mcp-remote` bridge. Add this to `claude_desktop_config.json` (`%APPDATA%\Claude\` on Windows, `~/Library/Application Support/Claude/` on macOS):

```json
{
  "mcpServers": {
    "nuxflow": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://your-site.com/api/v1/mcp", "--header", "Authorization:${NUXFLOW_AUTH}"],
      "env": { "NUXFLOW_AUTH": "Bearer <your_nuxflow_api_key>" }
    }
  }
}
```

Clients that support MCP sign-in (OAuth) need only the URL: leave the header out and they'll open the Allow page. Other clients (Cursor, custom agents) take the same URL and `Authorization` header in their HTTP transport settings. Replace `https://your-site.com` with your site's domain and restart the client.

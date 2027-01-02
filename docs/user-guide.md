# NuxFlow User Guide

Welcome to NuxFlow, the modern, edge-deployed CMS. This guide will help you navigate the dashboard and manage your content effectively.

## Getting Started

When you first install NuxFlow, you will be greeted by the **Setup Wizard**. This guide will help you configure your site name, administrator account, and initial settings without ever touching a configuration file.

Once setup is complete, you can access the admin dashboard at `/admin`.

---

## The Dashboard

The dashboard provides a high-level overview of your site's health and activity:
- **Finish setting up your site**: A checklist of what's still missing, such as storage or email. It ticks items off as you complete them.
- **Your plan**: On a hosted site with limits, what you've used of each one.
- **Quick actions**: Create a page, upload media, make a form or open Settings.

The menu on the left is grouped into **Content**, **Media**, **Audience**, **Sales**, **Site** and **Administration**. Select a group to open or close it, and your browser remembers which are open. You only see the sections your role can use.

**Command Palette (`Cmd+K` / `Ctrl+K`)**: Press `Cmd+K` on Mac or `Ctrl+K` on Windows/Linux (or click the search button in the top bar) from anywhere in the admin to jump straight to pages, posts, media, forms, products, or settings screens.

---

## Analytics

**Admin → Analytics** shows how many people visit your site and what they read. Editors and admins can open it. It covers the last 7, 30 or 90 days in your site's configured time zone:

- **Live count**: a badge at the top showing views in the last 5 minutes.
- **Page views**: the total, the average per day, your busiest day, and the change since the period before.
- **Page views per day**: a bar chart grouped by day in your site's time zone. Point at a bar to see that day's number.
- **Top pages & Entry pages**: your most-viewed pages and the landing pages where visitors start their visit.
- **Where visitors came from & UTM campaigns**: referring domains (such as `google.com`, with **Direct, or not shared** for typed addresses and bookmarks) plus `utm_source`, `utm_medium`, and `utm_campaign` breakdowns.
- **From AI assistants**: visits from ChatGPT, Perplexity, Claude, Gemini, Copilot and similar tools, counted by referrer or by the `utm_source` tag some of them add (ChatGPT often sends no referrer). Pair it with SEO → Crawler activity to see both sides: AI tools reading your site, and AI tools sending people to it.
- **Countries**, **Browsers**, and **Devices** (phone, tablet or desktop).
- **Click-to-filter & CSV export**: click any row in a breakdown table to filter the whole report by that page, referrer, campaign, country, browser, or device (active filters appear as removable chips at the top), or click **Export CSV** to download the current view.
- **Per-page views in Content**: the content list (**Admin → Content**) and each item's editor show its 30-day view count when analytics are configured.

### What is and isn't counted

NuxFlow's analytics don't use cookies and don't store anything about individual visitors. Each view records only the page, the visitor's country, the *name* of the website they came from (never the full link, which can contain search terms), and the type of device. That's why they don't need a cookie banner. Visitors can still switch the counting off: while analytics are on, every page has a **Cookie settings** link in the footer with a **Visitor statistics** switch (UK law asks for this). Code you add yourself (Google Analytics, ad pixels, chat widgets) usually does — see [Cookie banner](#cookie-banner).

- A view is counted when a page finishes loading in the visitor's browser, including pages served from the cache and pages opened from your menus.
- Not counted: search engines and other bots, the admin and sign-in pages, pages that don't exist, visitors whose browser blocks scripts, and visitors who switched visitor statistics off.
- New visits show within a few minutes. The page refreshes its numbers at most every 5 minutes.
- Cloudflare keeps the data for **3 months**. Days are grouped in your site's time zone (**Settings → General**).
- Analytics show **page views**, not separate people: someone who reads three pages counts three times.
- On very busy sites Cloudflare records a sample, so large numbers are close estimates rather than exact counts.

### Switching it on (whoever runs the NuxFlow install)

Analytics use **Cloudflare Analytics Engine**, which is included in the Workers Paid plan (around 10 million recorded views a month; check Cloudflare's pricing page for the current allowance). It is set up once for the whole install, and then every site gets its own Analytics page with only its own numbers.

1. In `apps/nuxflow/wrangler.toml`, uncomment the `[[analytics_engine_datasets]]` block (binding `AE`, dataset `nuxflow_analytics`) and deploy. Nothing needs creating first. Counting starts within the hour: pages already in the cache start sending views once their cached copy refreshes.
2. In Cloudflare, go to **My Profile → API Tokens → Create Token → Custom token**. Give it one permission, **Account → Account Analytics → Read**, for the account your Worker runs in.
3. In **Admin → Super Admin → Platform → Visitor analytics**, paste the token and your **account ID**, then save.

If a site's Analytics page says *"Cloudflare refused the analytics API token"*, the token is missing that permission or belongs to a different account.

The full instructions, including how to check it's working, are in the [Installation Guide](./installation.md#visitor-analytics).

---

## Content Management

### Pages vs. Posts
- **Pages**: Static content like "About Us", "Contact", or your Homepage.
- **Posts**: Dynamic, date-ordered content like blog entries or news updates.

### Content types and custom fields

**Admin → Content types** (admins only) lists the kinds of content on your site: pages, posts, events and so on. Add your own with **New content type**, for example "Properties", "Menu items" or "Team members". Give it a name (Properties), a name for one of them (Property) and a key (`property`, which can't be changed later). Open it from its **Open** button to list, add and edit its items like posts.

Each type also chooses which editor a new item **starts in**: Canvas (blocks, for laid-out pages) or the writing editor (for articles). Pages start in Canvas and everything else in the writing editor until you change it under **Fields → New items start in**. A new item can still be switched to the other editor before you write anything.

Any type, built-in or your own, can have extra **fields**. Click **Fields** and add as many as you need:

| Type | For | Shows as |
|---|---|---|
| Short text / Long text | A reference, a description | The text |
| Number | Price, bedrooms, square feet. Add something to go before (£) or after (sq ft). | £250,000 · 1,200 sq ft |
| Yes / no | Garden, pets allowed | Yes / No |
| One choice | Property type: House, Flat, Bungalow | The choice |
| Several choices | Amenities: Parking, Garden, EV charger | Parking, Garden |
| Date | Available from | 12 Mar 2027 |
| Link | A virtual tour, a booking page | A link |

In the editor, the fields appear in a **Details** panel in the sidebar and are saved with the item. Fields marked **Must be filled in to publish** can be left empty on a draft, but not on a published item. On the public page, they're listed in a box near the top (or under the content on a Canvas page). Untick **Show on the page** for anything just for you, such as an internal reference.

Removing a field hides it, but the values already saved are kept, and they come back if you add a field with the same key. Your own content types, their fields and every item's values are included in the site backup. A content type can only be deleted once it has no items.

#### Listing and filtering them

To show a type's items on a page, add a **Posts** block and set its **Content type** to the type's key (for example `property`). Each card shows the item's details (turn off **Show details** to hide them).

To let visitors narrow the list, tick **Use as a filter on listings** on the fields that matter (numbers, yes/no and choices), then turn on **Show filters and sorting** in the Posts block. Visitors get:

- a **from / to** range for each number ("Price £100,000 – £300,000", "Bedrooms 3 –"),
- a tick box for each yes/no field ("Garden"),
- a list for each one-choice field ("Kind: Any / House / Flat"),
- tick boxes for several-choice fields, where only items with every ticked option are shown ("Parking" and "EV charger"),
- **Sort by** each number field, low to high or high to low.

**The page's address.** Under the **Slug** box, the editor shows the page's full web address, with a button to copy it. A translation's address is the language plus the original's slug (`/es/about`), whatever its own slug. If you change a live page's slug, the editor reminds you that the old address will keep working: visitors are sent to the new one.

### The editors
A post or page is written in one of two editors:
- **The writing editor** (posts, and pages in Text mode): paragraphs, headings (three sizes; the title is already the page's main heading, so typing `# ` gives the largest one in the text), bold, italic, underline, strikethrough, highlight, inline code, links, bullet, numbered and task lists, quotes, code blocks, dividers, tables, images, videos, audio and embeds (a map or other iframe).
- **Canvas** (pages built from blocks — see **Canvas Page Builder** below): sections such as Hero, Text, Image, Gallery, Columns, Buttons, Forms, Pricing and many more. Canvas text blocks have bold, italic, lists and links; headings come from the blocks themselves (a Hero's headline, a Text block's title), not from a heading button.

**Links.** The link button takes a page on your site (`/about`), a section of a page (`#contact`), another website, `mailto:` or `tel:`. In the writing editor you can also type a page's name and pick it from the list. To change a link, click it: where it goes is shown under the text, with an **Edit** button (the toolbar's link button does the same). If a link's text is its own email address, changing the text changes the address it writes to as well. A link opens in the same tab unless you tick **New tab**. In the writing editor you can also tick **No-follow** (search engines don't treat the link as a recommendation), **Sponsored or affiliate** (Google asks for this on paid and affiliate links) and **Show as a button**. The writing editor's toolbar also has **Paragraph**, to turn a heading back into normal text, and **Clear formatting**, which removes bold, links and other styling from the selected text (handy after pasting from Word).

**Inserting things and finding words (writing editor).** Type **/** at the start of an empty line to get a list of things to insert: headings, lists, a checklist, a quote, a table, a divider, an image, a video, audio or an embed. Keep typing to narrow the list ("/vid"), use the arrow keys and press **Enter**, or press **Esc** to keep the slash as typed. **Ctrl+F** (**Cmd+F** on a Mac), or the magnifying glass in the toolbar, opens **Find and replace**: matches are highlighted, **Enter** goes to the next one (**Shift+Enter** the one before), **Match case** tells capitals apart, and **Replace** / **Replace all** change them. Replace all is one step, so one **Undo** puts everything back. The Button, CTA, Hero and Pricing blocks have their own **Open in a new tab** switch, and the Image block can link somewhere when it's clicked (when the lightbox is off).

**Writing with AI.** In the writing editor, the sparkle button drafts text from a short description (needs an AI provider, Settings → AI). The draft is shown first: read it, press **Try again** for another, or **Insert** to add it — to an empty post as its text, otherwise where your cursor is. Nothing is added until you press Insert, and the save is marked **AI-assisted** in the audit log.

The Canvas editor shows your page the way visitors see it: your theme, colours, fonts and light or dark mode are all applied while you edit. (The site's header and footer aren't shown — use **View** or **Preview link** to see the whole page.) The buttons in the editor's toolbar switch between **Desktop**, **Tablet** and **Phone** widths, or **Fit to editor**; your choice is remembered in that browser. On a phone, the page always uses the phone's own width.

Click a block to edit it. To add one, use **Add block** in the editor's toolbar (or the **+** between two blocks). The block picker has a search box (it searches block names and descriptions; press Enter to add the first match) and buttons to show one category at a time.

**Tip**: You can drag blocks by their handle to reorder them. On a touch screen, use the up and down arrows on the block instead.

**Unsaved changes are kept in your browser.** Autosave runs 10 seconds after you stop typing, and a new page isn't saved until you press Save. So that a crash, a closed laptop or a lost connection doesn't lose your work, the editor also keeps unsaved changes in this browser. When you open the page again, it offers **Restore them** or **Throw them away**. Saving clears the copy. A page password is never kept this way.

### Workflow States & Revision History
Content follows a simple workflow:
1.  **Draft**: Not on the public site. Everyone on the site's team can open it in the admin; only its author and editors can change it.
2.  **Pending Review**: (Optional) Ready for an editor or admin to check and publish.
3.  **Scheduled**: Will go live automatically at a future date. If the time you pick has already passed, the editor says so, and it goes live within a minute of saving.
4.  **Published**: Live on your website.
5.  **Archived**: Hidden from the site but preserved in the database.

**Taking a page down on a date.** For an offer, a job advert or anything else that should only be up for a while, set **Take down on** under Publish (editors only). At that time the page is archived: it leaves the site, search, feeds and the sitemap, and is still in **Admin → Content** to edit or publish again. Times are in your site's time zone. On a live page, press **Update** for a new date to count. The homepage can't be given one.

**A check before publishing.** When you publish or schedule a page that isn't live yet, the editor first lists anything worth a second look: no content, images without alt text, no search description or excerpt, no featured image (writing-editor pages), or required details left empty. These are suggestions: press **Go back and fix**, or **Publish anyway**. Pressing Update on a page that's already live doesn't ask.

**Changing a page that's already live.** Your edits on a published page don't appear on the site until you press **Update**. They're still saved as you go, every 10 seconds, so nothing is lost if you close the tab: the page shows **Changes not live yet**, and when you come back the editor opens with your changes (and who saved them last, and when). **Update** puts all of them on the site at once. **Discard changes** throws them away and goes back to what's live. If someone else changed the live page while you were working, Update asks before replacing their version with yours. Restoring an old version from **Revisions** works the same way: it goes into your changes, so you can check it before pressing Update. An AI assistant connected with an API key (MCP) works the same way too: its changes to a live page wait as **Changes not live yet**, saved under the key owner's name, until someone opens the page, checks them and presses Update. The audit log then marks that Update as **AI-assisted**.

**Previewing.** **Preview** opens the saved version in a new tab: for a draft, the page as it will be once published; for a live page with changes waiting, the page as it will be after Update (visitors still see the live page). **Preview link** copies a link you can send to someone without an account. A page has one link: pressing Preview or Preview link again keeps the same one and gives it another 48 hours, so a link you've already sent keeps working. A draft's link stops working once the draft is published, and any link stops when you change the page's password or who can see it.

**When someone else has it open.** If another member of your team has the same page open in the editor, a notice at the top names them. Nothing is locked, but changes save as you type, so whoever saves second is asked to copy their changes and reload. Agree who goes first.

**Team notes.** The **Team note** card in the editor holds one note for your team, such as "please check the prices before this goes live". It's never shown on the site, and saving it doesn't change the page or count as an edit. Editors can note any item; authors can note their own, even while it waits for review. The card shows who wrote the note last and when. An AI assistant connected to your site (see the MCP guide) can leave a note here too, under the name of the person whose key it uses. Notes aren't in site backups.

**Finding and changing several at once.** Above the list, **Author** shows only your own items (**Mine**) or one person's. Editors can tick several items and **Publish**, **Move to drafts**, **Send for review**, **Archive**, **Tag** or **Move to Trash** them together; each is changed just as if you'd done it on its own.

**The Trash.** Deleting a page or post from **Admin → Content** moves it to the Trash instead of deleting it straight away. It comes off your site at once, and its web address is free for another page. When the page was live, NuxFlow first asks what its old address should do, since people and search engines may have it saved: **send visitors to another page** (a permanent 301 redirect, which passes its search ranking on), **tell search engines it's gone for good** (410 Gone, which drops it from results faster), or **nothing for now** ("Page not found"; you can add a redirect later under **SEO → Redirects**). Restoring the page removes that rule again, so its address works once it's published. Moving several items at once doesn't ask. Pick **Trash** in the status filter to see what's there: **Restore** brings an item back as a draft, at its old address if nothing else has taken it meanwhile (otherwise at the nearest free one, which the message tells you), and **Delete for good** removes it with its comments and history. Anything left in the Trash for 30 days is deleted for good automatically. Translations go to the Trash and come back with their original. Your homepage, an event with paid bookings still to come, and a product customers can still download can't be moved to the Trash, for the same reasons they can't be deleted. Items in the Trash aren't in site backups or exports.

In the editor sidebar you can also change an item's **Author** and **Publish date**, save named **Revision milestones**, compare revisions with a side-by-side **Diff preview**, and restore any earlier snapshot. From **Admin → Content**, use **Export** to download content as Markdown or JSON, or apply **Bulk tag** actions to selected items.

---

### Categories & Tags

Group content with **taxonomies**. Every site starts with **Categories** (nestable) and **Tags** (flat), both offered on posts. Manage them under **Admin → Content → Categories & tags** (editors and admins):

- **Create your own taxonomy** (for example *Series* or *Regions*), choose which content types it applies to, and whether its terms can be nested.
- **Edit terms**: rename them, change their URL slug, nest them under a parent, reorder them with the arrow buttons, and set an SEO title, description, and share image for their archive page. Changing a slug automatically redirects the old URL.
- The number next to each term shows how many items use it; click it to see them in the content list.

In the editor, the **Categories & Tags** card lists the taxonomies that apply to what you're editing. Tick terms, add new ones inline (editors), or click **Suggest** to have AI pick matching terms from your title and text. Terms save together with the rest of the page.

On your site:
- Each term has an archive page at `/<taxonomy>/<term>` (for example `/category/news`), with its own RSS feed. A parent category's archive also lists its sub-categories' posts.
- `/<taxonomy>` (for example `/category`) lists every term that has published content.
- Posts show their categories and tags as links at the end of the article.
- The **Posts** block in the Canvas editor shows the latest posts, optionally from one category or tag.

## Media Library & Video Streaming

Manage all your assets in one place.

### Standard Media Library
- **Upload**: Drag and drop images, PDFs, audio or video files into the library (up to 20 MB each). Word and other office documents aren't accepted here; they can be sent through a form's file upload.
- **Where files are stored**: with an R2 bucket, everything goes there. When Cloudflare Images is also set up (Settings → Media), images up to 10 MB go to Cloudflare Images and everything else stays in R2.
- **Responsive WebP variants**: uploaded images automatically generate responsive WebP sizes and `srcset` attributes so visitors download the right size for their screen.
- **Grid & list views**: toggle between thumbnail grid and detail list views in **Admin → Media**, showing image dimensions, file size, and usage.
- **Editing & detail panel**: open any file's detail panel to edit Alt Text and Captions, inspect dimensions, or rewrite R2 URLs after changing your media domain.
- **Folders**: **New folder** makes a folder; while you're looking inside a folder it says **New folder here** and makes one inside it. The pencil next to a folder renames it or moves it into another folder (**Inside**). Two folders in the same place can't share a name. Deleting a folder moves its files and folders up into the folder it was in.
- **Uploading while you pick**: the media picker (choosing a featured image, or an image in a block) has an **Upload** button. In a single-image picker the uploaded image is chosen straight away; when adding several, the uploads are added to your selection. Files go into the folder the picker is showing.
- **Used on**: a file's detail panel lists the pages, posts and site settings (such as the logo) that use it. Deleting a file that's still in use asks you to confirm first, because those places would show a broken image or link.
- **Focal Point**: Set a focal point for images to control how they are cropped. Click anywhere on the live crop preview to move the focal point; the preview instantly re-centres on that spot so you can see the exact crop before saving.
- **EXIF Metadata**: When you upload a JPEG captured by a camera or smartphone, NuxFlow automatically extracts and displays the camera model, aperture (ƒ-number), shutter speed, ISO, focal length, and capture date from the file's embedded EXIF data. No configuration is required — the data is stored alongside the image record and shown in the media detail panel.

### Video Library (Cloudflare Stream)
For video bloggers and videographers, NuxFlow features an integrated, high-performance video hosting interface powered by Cloudflare Stream:
- **Direct-to-Cloudflare Uploads**: Videos upload directly from your browser to Cloudflare in resumable pieces, so very large files upload without hitting server payload limits or edge worker CPU timeouts.
- **Processing & Transcoding**: Once uploaded, videos are processed into adaptive bitrate streams in the background. NuxFlow polls the status automatically and updates the video record once it is ready.
- **Visual Previews**: Play your uploaded videos directly from the dashboard in a popup media player.
- **Copy URL for Canvas**: Open any video's **Manage** panel and click the copy icon next to the Stream URL to copy a ready-to-paste URL for use in a Canvas Video block.
- **Metadata management**: Update video titles and permanently delete videos (including from Cloudflare Stream) from the Videos admin page.

#### Setup (required before uploads will work)

Video uploads require Cloudflare Stream credentials. Configure them once in the admin — no code changes or redeployment needed:

1. Go to **Admin → Settings → Media**.
2. Enter your **Cloudflare Account ID** — visible in the right-hand sidebar on any page of the [Cloudflare dashboard](https://dash.cloudflare.com).
3. Create a **Stream API Token**:
   - In the Cloudflare dashboard, click your profile icon (top right) → **My Profile → API Tokens → Create Token**.
   - Select **Create Custom Token**.
   - Under **Permissions**, add: **Account → Cloudflare Stream → Edit**.
   - Click **Continue to summary → Create Token** and copy the generated token.
4. Paste the token into the **Stream API Token** field and click **Save**.

Once saved, the Videos tab in the media library becomes active immediately. If credentials are missing, upload attempts will show an error message pointing back to this settings page.

> **Cloudflare Stream vs YouTube and Vimeo**: NuxFlow supports all three as embed sources in the Canvas Video block. Use Cloudflare Stream when you want ad-free, branded playback or need to gate video behind a membership tier. Use YouTube or Vimeo for public content where platform discoverability matters — no credentials required. For a full comparison and vlogger workflow, see the **[Video & Vlogging Guide](./video.md)**.


---

## SEO & Settings

### Global Settings
In **Settings → General**, you can update:
- the site's **name**, **default language** and **time zone**;
- the **notification email**, where contact form messages go (your own email address when it's left empty);
- the **site mode**: **Maintenance mode** shows visitors a holding page while you work. You and your team can still sign in and use the admin.
- **Public registration**: lets visitors make their own accounts on your site. Self-service memberships need it.

**Settings → Appearance** has the header switches: **Show header bar**, **Show search icon** (a link to `/search`), **Sticky header** (stays at the top while scrolling) and **Logo size**. Under **Frontend footer**, **Show footer** decides where NuxFlow's own footer appears: **On every page**, **Only on pages without a Footer block** (for when you build your own with the Canvas Footer block; posts and listings keep the built-in one), or **Never**. It also has **Custom code** (see below).

### Per-Page SEO
Every Page and Post has an **SEO & Access** panel in the editor sidebar where you can:
- **SEO Title & Meta Description** — with live character-count progress bars (50–60 and 150–160 are the target ranges). **AI suggest** writes both from the page's saved content.
- **Google & Social Share Previews** — see how your title, URL slug, description, and share image will appear in Google search results and on social cards before publishing.
- **Social sharing** — optional **Share title**, **Share description** and **Share image** used only when the page is shared on social media (Facebook, LinkedIn, X, WhatsApp and the like). Left blank, they use the SEO title, meta description and featured image. See [Sharing links on social media](#sharing-links-on-social-media-open-graph).
- **Schema.org Type Picker** — choose the structured data type for a page (such as `Article`, `BlogPosting`, `WebPage`, `HowTo`, `Service`, or `Product`) instead of relying only on the default.
- **Focus Keyword** — enter the primary keyword for the page; NuxFlow checks whether it appears in both the title and description and shows a ✓/✗ indicator for each.
- **Internal links** — **Find link ideas** lists published pages about the page's topic (its focus keyword, else its title) that it doesn't link to yet, with a button to copy each address, and pages that mention the topic but don't link here yet, with the words highlighted so you can add a link there. Same language only; it reads the saved page, so save first if you've just added links.
- **Canonical URL** — override the canonical link for this specific page (useful for syndicated content or content that lives under multiple URLs).
- **Robots Override** — set `noindex`, `nofollow`, or combinations per-page. This overrides the content type's default (Admin → SEO → Indexing); the site-wide "hide from search engines" switch still wins.
- **Featured image** — set in the **Excerpt & featured image** card, not in this panel. It's shown at the top of the post and used as the picture when the page is shared (`og:image` and the X/Twitter card). Picking it brings the image's alt text and focal point from **Media**; you can change both under the preview, just for this page. Type what the picture shows in the alt text box, and click the preview on the part that should stay in view when the picture is cropped (in blog lists, the Posts block, related posts and at the top of the post). **Use the middle** puts it back. With no alt text set here, the one in **Media** is used.
- **Content Access** — control whether the page is public, members-only, tier-gated, or password protected.

### Password-protected pages

Choose **Password protected** under **Content Access** and set a **Page password**. Visitors see a short password form instead of the page; once they enter it, their browser remembers it for 30 days. This is meant for things like a client's private photo gallery.

- Share the password with whoever should see the page. Signed-in team members (author and up) can always view it without one.
- To change the password, type a new one and save. Everyone who used the old password is asked for the new one.
- Password-protected pages are left out of search, sitemaps, feeds and post listings, and tell search engines not to index them.
- Translations of the page use the same password.
- Images on the page are stored at long, unguessable addresses, but anyone who is given an image's direct link can open that image. The password protects the page, not each file.

### Site-wide SEO (Admin → SEO)

Admins configure site-wide SEO in **Admin → SEO**. Editors can open the same page to manage **Redirects** and run the **Audit**.

- **Global defaults** — the homepage title and default meta description (used by the homepage, the blog index, archives, and any page without its own description), the canonical URL prefix, a default share image picked from the media library, and a switch that hides the whole site from search engines. **AI suggest** writes a title and description from your site's published content.
- **Automatic share images** (on by default, under Global defaults) — a page with no featured or share image of its own shares a picture of its title instead of the site's default image: your logo (or your site name when there's no logo), the title, one line of description and your address, in your accent colour, heading font and light or dark look. The description line is the page's share description, else its meta description, else its excerpt. It changes by itself when the title or that description changes. The homepage and archive pages keep the default share image. Turn it off to use the default image everywhere.
- **Social & verification** — your X (Twitter) handle (sent as `twitter:site`), links to your social profiles (published as schema.org `sameAs` so search engines and AI assistants connect them to your site), and verification codes for Google Search Console, Bing Webmaster Tools, Yandex, and Pinterest. You can paste either the code or the whole `<meta>` tag.
- **AI & crawlers** — see below.
- **Indexing** — hide whole content types (for example, events) or category/tag archives from search engines (all of them, or only those listing fewer than a number of posts you choose, so a tag used once doesn't become a thin page of its own), add custom `robots.txt` rules, turn on IndexNow, and handle duplicate hostnames.
- **Redirects & 404 log** — see below.
- **Audit** — lists every published page with missing, short, long, or duplicate titles and descriptions, focus-keyword gaps, missing share images, broken internal/menu links, links to other websites that no longer work, and noindexed pages, plus site-level gaps. Each row links straight to the editor. Links to other websites are checked in the background (a few an hour, each about once a week), starting from the first time you open the Audit, and one is only reported after failing twice in a row a day apart, so a site that was briefly down isn't flagged. Sites that turn away automated checks ("forbidden" or "too many requests") are treated as working.
- **Bulk edit** — every published page of a content type in one table, with its search title, description and search-engine setting (index or no index) editable in place. Find a page by title or address, change as many as you like, and press **Save changes**. A page someone else changed while you were editing is left alone and says so. Editors and admins.

### Sharing links on social media (Open Graph)

When someone pastes a link to your site into Facebook, LinkedIn, X, WhatsApp, Slack, Discord or a messaging app, the app reads tags in the page's `<head>` to build the preview card. NuxFlow writes all of them for you — you never need to add Open Graph or Twitter card tags in **Custom code**, and tags added there would compete with NuxFlow's own.

What each page sends:

- **Title** (`og:title`, `twitter:title`) — the page's **Share title**, else its SEO title, else its title.
- **Description** (`og:description`, `twitter:description`) — the **Share description**, else the meta description, else the excerpt, else the site's default description.
- **Picture** (`og:image`, `twitter:image`, with `twitter:card` set to `summary_large_image`) — the first of these that exists:
  1. the page's **Share image** (SEO panel),
  2. its **featured image**,
  3. its **automatic share image** (when switched on; not for the homepage),
  4. the site's **default share image** (Admin → SEO → Global defaults).

  For a featured image, the automatic image and the default image, the picture's width, height and alt text are sent too (`og:image:width`, `og:image:height`, `og:image:alt`), taken from **Media** — so fill in the alt text there.
- **Site name** (`og:site_name`) — your site's name from **Admin → Settings → General**. Change it there; theme and starter bundles don't rename your site.
- **Address and type** (`og:url`, `og:type`, `og:locale`) — the page's one public address; posts are `article` (with published and updated dates and the author), everything else `website`.
- **X handle** (`twitter:site`) — from **Admin → SEO → Social & verification**.

Tips:

- Make share pictures **1200 × 630 pixels** (a 1.91:1 shape). Most apps crop other shapes to that, so keep text and faces away from the edges.
- Set a **default share image** — the homepage uses it, and so does every page that has no picture of its own when automatic share images are off.
- Social apps keep their own copy of a preview for days. After changing a picture, use the app's own tool to refresh it (for example Facebook's Sharing Debugger or LinkedIn's Post Inspector). Automatic share images get a new address whenever the title or description changes, so apps pick those up by themselves.

> Hiding the site from search engines sends a `noindex` header on every page but keeps crawling allowed. A crawler that isn't allowed to fetch a page never sees its `noindex`, so a page that is already indexed could otherwise stay in search results.

### Generative Engine Optimization (GEO)

NuxFlow builds AI discoverability into the site itself, with no plugins or third-party services.

#### What's generated automatically
- **`/llms.txt`**: a Markdown index of your site for AI assistants ([llmstxt.org](https://llmstxt.org)). Pages are grouped by content type, with your optional introduction at the top. Each link points to the page's Markdown version.
- **`/llms-full.txt`**: the full text of your pages as Markdown in one file.
- **Markdown versions of every page**: add `.md` to any page URL (`/about.md`; the homepage is `/index.md`), or request the page with `Accept: text/markdown`, to get clean Markdown. It uses about 80% fewer tokens than the HTML. Pages advertise this version with a `<link rel="alternate" type="text/markdown">` tag.
- **Structured data (JSON-LD)**: `BlogPosting` for posts, `Event` for events (dates, location, or online link), `WebPage` for everything else, `FAQPage` whenever a page has an Accordion block, `BreadcrumbList`, and site-wide `Organization` (with your social profiles) and `WebSite` with `SearchAction`.
- **hreflang**: translated pages link to each other in the page `<head>` and in `sitemap.xml`.
- **`/sitemap.xml`**: every indexable page at its real URL. Translations appear at `/es/page`. Pages marked noindex are left out, and each page carries a valid `lastmod` date. Category and tag archives are listed only when they have published content (and, with **Hide archives with only a few posts** set, at least that many items).
- **`/sitemap-images.xml`**: each page listed with the images it actually shows: its featured image plus every image in its body. Images used only in drafts or members-only content are never listed.
- **`/atom.xml`**: an Atom 1.0 feed alongside the RSS 2.0 feed at `/feed.xml`.

#### AI crawler settings
Go to **Admin → SEO → AI & crawlers** to choose one of three options:
- **Allow all AI crawlers**: training, AI search, and live assistant fetches are all allowed.
- **Block AI training, allow AI search** (recommended): blocks model-training crawlers such as GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, CCBot, Meta's crawler, and Bytespider. AI search and answer crawlers can still read and cite your pages; these include OAI-SearchBot, ChatGPT-User, Claude-SearchBot, PerplexityBot, and DuckAssistBot.
- **Block all AI crawlers**: your site won't be cited in AI answers. `llms.txt` and the Markdown versions are also switched off.

Your choice is also published as a **Content Signal** (`Content-Signal: search=yes, ai-input=yes, ai-train=no`, for example). It appears in `robots.txt` and as a header on every page. Without that header, Cloudflare's Markdown for Agents feature would label converted pages as allowed for AI training.

The **Crawler activity** table shows which search engines and AI crawlers have been visiting over the last 7, 30, or 90 days, and which pages they fetched last. Crawlers are identified by the name they report (their user agent).

> **Cloudflare settings override this page.** In the Cloudflare dashboard, **AI Crawl Control → Block AI bots** blocks AI crawlers before they reach your site. **Managed robots.txt** adds Cloudflare's own AI-blocking rules in front of yours. Both apply to every site on that Cloudflare zone. If you want AI search visibility, check that neither contradicts your choice here.

#### IndexNow
Turn on **Admin → SEO → Indexing → IndexNow** to notify Bing, Yandex, Seznam, Naver, and other IndexNow search engines the moment a page is published, updated, renamed, or deleted. Google doesn't take part in IndexNow and finds changes through your sitemap. NuxFlow creates your key and serves it at `/indexnow-key.txt`. Use **Submit all URLs now** once after turning it on.

#### Duplicate hostnames
Your site may also answer on its `*.workers.dev` address or on a www/apex twin of your domain. NuxFlow sends `noindex` on every hostname other than your primary domain. You can also have those hostnames 301-redirect to it (**Indexing → Duplicate hostnames**). To stop serving the `workers.dev` address entirely, set `workers_dev = false` and `preview_urls = false` in `wrangler.toml` once your custom domain works.

### Redirects
In **Admin → SEO → Redirects** you can create, edit, and delete redirects of these types:
- **301 / 308**: permanent.
- **302 / 307**: temporary.
- **410 Gone**: tells search engines a page was removed for good. It needs no destination.

Rules match regardless of letter case, trailing slashes, and query strings, and the visitor's query string (such as `?utm_source=…`) is passed on to the destination. Wildcard prefixes (such as `/old-blog/*` → `/blog/$1`) are supported, and each rule tracks how many times it has been hit. Chains are collapsed automatically: if A→B exists and you add B→C, A is updated to point straight to C. Use **Import CSV** or **Export CSV** to bulk-manage `from,to[,status]` lines, for example when migrating from another CMS.

**404 log**: **Admin → SEO → 404 log** records missing URLs visitors hit, with one-click **Create redirect** to fix broken links as they appear.

**Renaming a published page creates its redirect for you.** Changing a published page's URL slug automatically adds a 301 from the old URL to the new one, including the URLs of its translations.

---

## Multilingual Support (i18n)

NuxFlow features native multilingual support that allows you to translate and serve content in multiple languages.

> **Admin interface language:** The NuxFlow admin dashboard is intentionally English-only for v1. Public-facing pages, navigation menus, visitor UI strings, and content are multilingual.

### 1. Translating Content in the Editor
When editing an existing post or page, editors (and admins) click the **Translate** button in the top toolbar, then **Translate with AI** (needs an AI provider, Settings → AI) or **Translate by hand** (no AI: a linked draft copy of the original for you to translate yourself).
- Choose a language from the list (English included, when your site's main language is another one), or **Another language…** to type a code such as `pt-BR`.
- The AI copies your layout and translates the text, headings and SEO details. The translation keeps the original's featured image and comments setting.
- The translation is saved as a **Draft** linked to the original, so you can check and correct it before publishing. Translating into the same language again updates that draft; the text it had before is kept in its revision history.

### 2. Managing Translations
- **Badges:** In **Admin → Content**, translations are marked with visual badges (e.g., `ES`, `FR`) and a `Translation` label next to their titles.
- **Language Filtering:** Use the language dropdown selector in the Content header to filter items by language.
- **Languages card:** in the editor, the **Languages** card lists the item's other versions and their status, and links between the original and its translations. On an original, **Link an existing page as a translation…** makes a page you already wrote in another language its translation (same kind of item, a different language, and not one that has translations of its own).
- **Deleting:** deleting an original deletes its translations too.
- **Lists and feeds:** the blog, category pages and RSS feeds list each item once, in its original language. Visitors switch language on the page itself.

### 3. Public Routing & Switching
- **URL Strategy:** Translated pages are served at path-prefixed URLs (e.g., `/es/my-page`). If a visitor lands on a translated URL that has not been published yet, the CMS automatically falls back to showing the original language version.
- **Language Switcher:** A globe dropdown picker appears in the header on pages with available translations, allowing visitors to change languages instantly.
- **Right-to-left languages:** pages in Arabic, Hebrew, Persian or Urdu are shown right to left.
- **Menus:** on a page in another language, your menu's links go to that language's published translation of each page, when there is one. For menu labels in that language too, make a menu for it: in **Admin → Navigation**, give a menu a **Language** and the same location; pages in that language show it instead.
- **NuxFlow's own words** on public pages (reading time, "On this page", share buttons, search, the blog list, the password form, "Page not found") appear in the page's language for the site languages in the list, and dates are written that way too.

---

## Events System

Manage conferences, workshops, meetups, and webinars, displaying them on calendars and letting visitors subscribe or RSVP.

### 1. Creating Events
Go to **Content → Events** in the admin menu and select **New event**, or select **+** on a day in the **Calendar**. In the editor sidebar, fill out the **Event Details** card:
- **Start & End Times:** The date and time of the event, in your site's time zone (**Settings → General**). An event needs a start before it can be published. The end is optional.
- **All Day Event Switch:** For an event with no set hours. You enter its first and last day instead.
- **Location / Venue:** An address, or "Online".
- **Registration URL:** An optional external link (e.g. Zoom, Eventbrite, or a checkout page).
- **Let visitors RSVP on this page:** See "RSVPs" below.

Then publish or schedule the event. Its page shows visitors when and where it is, with an **Add to calendar** button.

Visitors always see the time in your site's time zone, labelled, so a 6pm event in London reads as 6pm for everyone. Translating an event keeps its details.

### RSVPs
Switch on **Let visitors RSVP on this page** to show a form on the event's page.
- **Places available** limits how many can come. Leave it blank for no limit.
- **RSVPs close** is optional. Otherwise they close when the event starts.
- **Bookings close (hours before)** is optional too, such as 2 for “closes 2 hours before”. For a repeating class, each date closes that long before its own start.

A visitor enters their name, email and how many places they want (up to 10), then gets an email with a link to confirm. A place is only taken once they confirm, so made-up addresses can't fill an event. Every email has a link to cancel, which works until the event starts. After that, only you can change the booking.

When an event is full, people join a waitlist. If someone cancels, or you add more places, the person who has waited longest gets the place and an email telling them so.

If your site has no email provider set up, RSVPs take effect straight away, with no email.

#### A form to fill in when booking

For a health waiver, a "before your first session" questionnaire or anything else you need from everyone who books, build the form under **Admin → Forms** and choose it under **Form to fill in when booking** in the event's settings. The questions then appear in the booking box on the event page, and **nobody can book or pay until the required ones are answered**. "Show only when…" questions and signatures work as they do on any form; file uploads aren't offered here.

Each person's answers are saved as a submission of that form once their booking is confirmed (a checkout never finished or a confirm link never pressed leaves nothing behind), so you'll find them in its **Submissions** inbox with two extra columns: **Booking** (the event and date) and **Booked by** (their name and email). The form's notification email and any plugins listening for form submissions are triggered as usual. For a repeating class, the same form is used for every date.

Every email to someone with a place (booked, off the waitlist, details changed, the reminder) has an **Add to my calendar** button for their date, with the place included. It works for members-only events too, and once someone cancels, the file no longer adds the date.

Before an event, everyone coming gets a reminder email: by default the day before, or whenever you set under **Reminder (hours before)** in the event's details (0 for none). You can add a **Second reminder** closer to the start, such as 2 hours before. A reminder is skipped for anyone who booked less than half that time before the start, since they've just had their booking email. If you change an event's time or place they're told, and if you call a date off they're told and refunded. (**Cancel event** or **Cancel this date** on the attendee list.)

#### Showing an event as postponed or cancelled

In the Event Details card, **Status** can be **Going ahead**, **Postponed (new date to follow)** or **Cancelled**. While an event is postponed or cancelled, its page says so in a banner, the calendar block marks it, search engines are told (Event structured data), and people’s calendar apps show it as tentative or cancelled. New bookings stop.

Changing the status on its own sends no emails and refunds nobody. To tell everyone who booked and give their money back, use **Cancel event** on the attendee list, which also sets the status to Cancelled.

### Repeating classes
For anything on a regular schedule, such as yoga every Tuesday and Thursday, set **Repeat** in the Event Details card instead of making an event for each date:
- Choose daily, weekly or monthly and how often. For weekly, choose the days.
- **Last date** is optional. Otherwise it carries on.
- The start and end you set are the first date's. Every other date keeps the same time by the site's clock, including across a clock change.

Each date has its own places and its own attendee list, with a date picker at the top of the list. Visitors choose a date on the event's page. To call off one date, such as a holiday, select it on the attendee list and choose **Cancel this date**. The series carries on without it.

Changing the rule so a date no longer exists cancels that date's bookings and refunds them, the same as calling it off.

#### Changing one date

When one date is different, such as a later start, another venue or a cover teacher, choose it under **Change one date…** below the rule. Set a new start and end time (not for all-day events), a location, a teacher or a room for that date only. Anything you leave as it is stays as the series has it, and a new start on its own keeps the class the same length. The changed date shows everywhere the series does: its page, the calendar block, calendar files and feeds.

When you save, everyone booked on that date is emailed the new details. The pencil next to a changed date edits it, and the undo arrow puts it back as the rest of the series.

### Paid bookings
Give an event a **Price per place** to charge for it. Visitors book with no account: they enter their name and email, pay on Stripe's page, and get a confirmation email. It needs Stripe set up, with its webhook, in **Settings → Payments** (see the [Payments Setup Guide](./payments-setup.md)). Until then a paid event's page says booking isn't open.

- **Places while someone pays:** a place is kept for about half an hour while someone is on Stripe's page, so it can't be sold twice. If they don't finish, it's released. Refreshing the page and starting again doesn't charge them twice.
- **Refund if cancelled this many hours before:** people who cancel in time get their money back automatically. After that they can still give up their place so someone else can have it, but they keep nothing. Leave it blank to allow it any time before the start.
- **If you cancel someone** from the attendee list, or call off the date, they're always refunded, whatever that setting says.
- **A full paid event** has a waitlist. When a place opens it's kept for the next person for 24 hours, or until the event starts if that's sooner, and they get a link to pay. If they don't, it goes to the next person.
- **Refunds made in Stripe's dashboard** are followed: a full refund cancels the booking and frees the place. A partial one leaves the booking alone.

Payment goes to the Stripe account in your settings. Card payments only, as a place has to be certain straight away.

### Class passes
A class pass is a block of sessions bought in one go. Set them up in **Sales → Class passes** in the admin menu (admins only): a name, how many sessions, a price, and optionally how many days it lasts. Add the **Class Passes** block to a page to sell them. They're also at `/booking/passes`.

No account is needed. A pass belongs to the email address it was bought with. To use it, a visitor chooses **Use my class pass** on a class and enters that address, and we email a link to confirm. That link is what stops someone else spending their sessions by typing their address.

- One session is used per place. For a longer class that should cost more, set **Sessions per place** in the event's details, such as 2. Cancelling in time puts them back. If the pass has run out or been refunded by then, the booking says the session can't be used again.
- A pass has to be valid on the date of the class, not just on the day they book.
- Where someone has several passes, the one that runs out first is used first.
- Turn off **Can be booked with a class pass** on any event that shouldn't take them.
- **Only for classes tagged** limits a pass to classes with those terms, such as a "Beginners" pass. A pass keeps the terms it was bought with.
- **Intro offer** sells the pass only to an email address that has never bought anything from your site before.
- **Add for someone** records a pass sold in person. No money is taken, and they're emailed how to use it.
- **Refund unused sessions** gives money back for what's left, at its share of the price paid, and stops the pass.

Visitors can see their bookings and passes (and any shop orders) at `/booking/my`: they enter their email and get a link that works for 7 days.

Pass holders are personal data your site holds. They, and the attendee lists, aren't in site backups (the passes you sell are). Mention both lists in your privacy policy.

### Discount codes and tax
In **Settings → Payments**, the **Bookings and class passes** card controls Stripe's checkout for paid places and passes:
- **Discount codes** adds a box for a code on Stripe's page. Make the codes in your Stripe dashboard (Product catalogue → Coupons). A code that takes off the whole price still books the place or gives the pass, with nothing to pay.
- **Stripe Tax** has Stripe work out and add tax from the customer's billing address. Switch Stripe Tax on in your Stripe account first. **Prices include tax** says whether your prices already include it.

The card has its own Save button. Discounts and tax show on the attendee list, the class passes list and in the CSV exports.

### Teachers and rooms
Add your teachers and rooms under **Content → Teachers and rooms** (editors and above). A room can have a number of places. Then pick them in an event's details.
- A room's places cap the event's: a class in a room for 12 never takes more than 12, whatever its own limit says.
- Two classes can't be in the same room at the same time. Saving one that would be refuses and names the other class. This checks every date of a repeating class, and only classes that are live and going ahead.
- The teacher and room show on the event's page, in booking emails and calendar files, and on the calendar block.
- Hiding one keeps it on the events that have it, but it can't be picked again. Deleting one takes it off every event.

They're in site backups, and events are linked back to them by name when restored.

To see who is coming, open the event and select **View attendees** (editors and above). From there you can export a CSV, email all confirmed attendees (for a repeating class, those booked on one date, or with no date chosen everyone booked on a date still to come), add someone by hand (including pay-at-the-door bookings; tick **Email them to say they're booked** to send them the usual booking email), move or cancel a booking (the person is emailed), and erase someone's details if they ask you to. You can also mark who came and who didn't (**Mark as came** / **Mark as didn't come** in a booking's actions), filter the list by it and see the counts at the top; it's in the CSV too. Attendee lists are personal data that your site holds: mention them in your privacy policy. They aren't included in site backups.

**Today's bookings** (Content → Today's bookings, editors and above) is the door list: everyone with a confirmed place at an event, or a confirmed appointment, on one day, in time order and in your site's time zone. It includes all-day events and every day of a multi-day event. Tick people off as they arrive (the count at the top keeps track) and mark anyone who didn't come with **No-show**, search for a name, step to another day, or print it. It also shows who still has to pay at the door. Ticks are saved as you go, so several people can work the door at once.

### 2. Events Calendar Block
To display events on your website:
- Add the **Events Calendar** block to a Canvas page.
- Choose between **List view** (a timeline of event cards, upcoming or past), **Calendar Grid** (a month grid visitors can page through; selecting a date shows its events) and **Weekly timetable** (the week laid out by day, for a class schedule).
- On the timetable, **Filter buttons from taxonomy** turns a taxonomy's terms into buttons visitors can filter by. Make a taxonomy such as "Class type" that applies to events, tag each class, and enter its slug here.
- Each event shows its teacher and room, if it has them. **Let visitors filter by teacher and room** adds a choice of each above the events.
- Each event links to its own page. Visitors can select **Add to Calendar** to download a standard `.ics` file.

### 3. Subscription & Feeds
- **Calendar Feed:** NuxFlow automatically hosts a standards-compliant iCal feed at `/events.ics`. The block's **Subscribe to this calendar** link opens it in the visitor's calendar app, or they can paste the address into Apple Calendar, Google Calendar, or Outlook.

### 4. The Admin Calendar
**Content → Calendar** in the admin menu shows everything with a date: events, scheduled and published content, and drafts with a planned date. Dates are in your site's time zone.
- Select **+** on a day to add an event or a post. Choose which, give it a title, and carry on in the editor with the date filled in.
- Drag an item to another day to move it. Events keep their time and length, and scheduled posts keep their time. Published posts can't be moved, as the date they went out is a fact, and nor can one date of a repeating event: change the series in its editor.
- **Unscheduled** lists drafts with no date yet. Drag one onto a day to give it a planned date. It isn't published until its status is set to Scheduled.
- Filter by type or status, switch to the **Agenda** list, and choose whether weeks start on Monday or Sunday.

Dragging needs a mouse or trackpad. On a phone or tablet, change the date in the editor.

---

## Shop

> The full guide, with setup, testing and troubleshooting, is the **[Shop Guide](./shop.md)**. This is the short version.

Sell physical and digital products from your site. The shop is off until you turn it on in **Sales → Shop** (admins only). On a hosting platform, your plan has to include it.

Turning it on adds **Products** to the admin menu and a **Collections** taxonomy for grouping products (it can nest: Bags → Totes). Turning it off hides prices and products from visitors straight away and deletes nothing.

### Shop settings
- **Currency:** every price in the shop is in it. Changing it doesn't convert prices you've already typed.
- **Prices you enter:** either they include tax (usual in the UK and EU), or tax is added at checkout (usual in the US).
- **Collect tax with Stripe Tax:** Stripe works out and collects VAT or sales tax at checkout. It costs an extra Stripe fee per sale, and only collects where you've told Stripe you're registered. Registering is your job; leave this off if you aren't registered.

### Products
A product is a page like any other, so it has the editor, revisions, translations, SEO and search. The **Product** card in the editor's sidebar holds what's specific to it:

- **Options** such as Size and Colour. Type the values separated by commas (`S, M, L`), then press **Update variants** to make one variant for each combination. Variants you already had keep their price and stock.
- Each **variant** has a price, an optional "was" price shown struck through, an optional SKU, and whether it's **Posted** (physical) or a **Download**. Posted ones can track stock and have a weight.
- **Track stock** counts down as people buy. Change the number whenever new stock arrives: it's saved as a change from what you saw, so anything sold while you were editing isn't put back.
- A variant can have its own picture, shown when a visitor picks it. **More pictures** adds to the featured image.
- Turn **On sale** off to stop selling one variant without deleting it.

The product page shows the pictures, price, a choice for each option and whether it's in stock. Stock is checked fresh when the page opens, so a cached page never shows something as available that has sold out.

Two blocks show products on other pages: **Products** (a grid, all products or one collection) and **Product** (one product, large, by its slug). Turn on **Show search, sorting and pages** in the Products block for a full shop page: visitors can search by name, sort by newest, price or name, and move through pages (the block's **Number of products** is then how many each page shows). A product with only one variant can go straight into the basket from the Product block.

**Google Shopping:** while the shop is on, `https://your-site/products.xml` lists your posted products in Google Merchant Center's format (the address is shown on Sales → Shop). Add it in Merchant Center as a scheduled fetch and your products can appear in Google's free Shopping listings, with price, sale price, stock, pictures and delivery prices kept up to date from the shop. Downloads are left out, as Google doesn't allow most of them. Products have no barcode (GTIN) or brand field yet, so they're listed as items without one, which suits things you make yourself.

### Delivery, returns and downloads (Sales → Shop)
- **Countries you post to:** two-letter codes such as `GB, IE, FR, US`. Leave it empty to sell downloads only. Visitors give their address on Stripe's page.
- **Delivery options** (up to 10): each has a name, the countries it's offered in (blank means all of them), a price per order, an optional extra **per kg**, and optionally free delivery from a basket total. For example: *Royal Mail* and *Express* for `GB`, and *International* for everywhere else you post to. Every country you post to needs at least one option. Delivery is only charged when something in the basket is posted.
- **By weight:** set a weight on each product variant. The per-kg price is added for each started kilogram of what's posted (1.2 kg counts as 2), so leave it at 0 if weight doesn't matter.
- At checkout, customers choose their country and then one of the options for it. Stripe's page then only takes an address in that country, so the price can't change after they've chosen. The option they paid for shows on the order, the packing slip and their receipt.
- **Accept discount codes:** customers can type a code on Stripe's payment page. You make the codes in your Stripe dashboard (Product catalogue → Coupons, then add a promotion code): a percentage or amount off, an end date, how many times it can be used, or first orders only. The order, the receipt and Admin → Orders show the discount and the code used. A 100%-off code works too: the order goes through with nothing to pay.
- **Ask for a phone number:** Stripe's payment page asks for one, and won't continue without it. You'll find it on the order in Admin → Orders, for posted and collected orders alike.
- **Low stock:** admins are told when an order takes a product to the number you set (3 to start with) or fewer, and again when it sells out. Each admin can choose email or not under **Account → Notifications**. Set it to 0 to turn it off.
- **Let customers add a note:** an optional box on Stripe's payment page for a gift message or delivery instructions (up to 255 characters). You choose its label ("Gift message or delivery note" to start with). The note is shown on the order in Admin → Orders and on the packing slip, and repeated in the customer's receipt and order page.
- **On receipts:** your seller name, address, VAT number (only if you're VAT registered) and company number (for a limited company). In the UK and EU an order confirmation should say who the seller is and give a postal address. Leave the name and address blank to use the ones in Settings → Business. Either way, these appear only on receipts and customers' order pages, not on your site. Receipts also show the order date, the email and phone from Settings → Business, and a link to your returns policy page. With a VAT number and prices that include tax, the receipt says "Prices include VAT". It isn't a full VAT invoice with the rate for each item.
- **Returns policy page:** the slug of a page you've written. Buyers have to tick a box to say they've read it before paying. In the UK and EU, people buying online can usually cancel within 14 days; NuxFlow gives you the page and the box, not legal advice.
- **Downloads:** how many times each download link works and for how many days after paying (5 times and 30 days to start with).
- **Ask download buyers to give up their 14-day right to cancel** (on to start with): in the UK and EU, someone who buys a download can usually cancel within 14 days, even after downloading, unless they agreed to get it straight away and to lose that right. With this on, anyone buying a download ticks a box saying "I want my download now. I understand that once the download starts, I lose my right to cancel." They can't pay without it, their receipt repeats it, and Admin → Orders shows when they ticked it. Turn it off only if you don't sell to the UK or EU. This isn't legal advice.

A **Download** variant needs its file: once the product has been saved, use **Upload file** on that variant in the editor (up to 100 MB). The file is kept privately and only reached through the signed link in the buyer's receipt. Download files count towards your storage.

### Buying
The basket icon in the header opens `/checkout`. The basket is kept in the visitor's browser, so it works without an account. Every time the basket opens, prices and stock are checked again, and anything that can't be bought as it is gets a note.

**Pay securely** sends them to Stripe's checkout, which asks for card details, the delivery address and, with Stripe Tax on, works out the tax. While they pay, the stock for their order is kept for them, about half an hour, so the last one can't be sold twice. If they press Stripe's back link, it goes back on sale straight away; if they just leave, within a minute or so of the half hour running out. If a payment arrives after their stock went back and it's sold out by then, they're refunded in full automatically and emailed to say so.

Afterwards they get a receipt by email, with a link to their order. That link shows the order and any downloads; no account is needed.

**Free downloads** (a download priced at 0, such as a guide you give away) need no card. When everything in the basket is a free download, the button reads **Get my download**: the visitor gives their email address, the order is placed at once, and the link to the download is on the next page and in the email. Free downloads show in Admin → Orders like any other order. A free item that has to be posted still goes through Stripe to pay for the postage.

To see all their past orders, customers go to **My orders and bookings** (`/booking/my`, also linked from each order page), enter the email address they ordered with, and get a link that works for 7 days. It lists every paid order on that address, newest first, with a link to each one, alongside any bookings, appointments and class passes.

Card payments only, as with paid bookings. Stripe needs the `checkout.session.expired` and `charge.refunded` webhook events as well as `checkout.session.completed` (see the [Payments Setup Guide](./payments-setup.md)).

### Orders
**Sales → Orders** (admins, and editors if you turn on **Editors can handle orders** in Admin → Shop) lists everything people have paid for on your site in one place: shop orders, paid bookings, class passes, and memberships bought in one go. A shop order shows where to post it and how often each download has been used. Subscriptions aren't orders; they stay under **Memberships**.

- **Sales** (the default view) shows paid orders, including refunded ones. **Everything** also shows checkouts people started and didn't finish. Unfinished ones are cleared away after 90 days; paid orders are always kept.
- Search by name, email or order number (`1042` or `#1042`).
- **Summary** (top right) shows what was taken in the last 7 days, 30 days, 90 days or 12 months: takings less refunds, the number of orders and the average order, each compared with the same length of time before, plus the ten best sellers. Orders count on the day they were paid.
- **Download CSV** saves the orders the list is showing (with its filter and search) as a spreadsheet: one row per order, with the items, amounts, discount code, delivery address, tracking and the customer's note. Up to 5,000 orders at a time.
- **To send** shows paid orders with something to post or hand over that you haven't marked yet. Each one has a **To send** (or **To hand over**) badge in the list.
- **Mark as sent:** open the order, add the courier's tracking number and link if you have them, and press **Mark as sent**. Tick the box to email the customer that it's on its way, with the tracking. Their order page shows when it was sent and links to the tracking too. **Change tracking** fixes a typo; **Undo** puts it back on the To send list. For click and collect, press **Mark as collected** once they've picked it up (no email).
- **Packing slip** opens a printable page with the order number, the address (or who's collecting) and what to pack, without prices, so it's fine for gifts.
- Open an order to see what was bought, the total, tax, and any refunds.
- **Refund** gives back all of what's left, or part of it. A part refund only returns money. A full refund also ends what was bought: the booking is cancelled and its place freed, a class pass stops, or one-time membership access ends.
- On a full refund of a shop order with posted goods, tick **Put the items back in stock** when they've come back in a state you can sell again. Leave it off if they kept them, or they came back damaged. A part refund never changes stock, and neither does a refund made in Stripe's dashboard.
- Refunds made anywhere are shown: from here, from cancelling a booking, from **Refund unused sessions**, or in Stripe's dashboard.

**Editors can handle orders** (Admin → Shop, off to start with) is for whoever packs and posts without being a full admin: editors can then open Orders, see customers' names and addresses, mark orders sent, print packing slips, resend receipts and download the CSV. Refunds and the Summary stay with admins.

Orders hold names and email addresses, so mention them in your privacy policy. Erasing someone's details from an attendee list or a pass leaves their orders, which are your record of the sale.

## AI Features

NuxFlow includes AI-powered tools throughout the editor and admin, plus a couple of AI features visitors interact with directly. Every feature below runs on Cloudflare Workers AI with no third-party API key or account needed — just one binding to uncomment before your first deploy (see [Installation → AI Providers](./installation.md#ai-providers) for that one step, and for using OpenAI/Anthropic/Gemini/DeepSeek/a self-hosted Ollama instead, or adding response caching via AI Gateway). In **Settings → AI**, admins can also switch AI features on or off for the site and override the default fast/smart model per provider.

### Writing Assistant
Available inline while editing a page or post:
- **Improve writing** — select some text (in the writing editor, or in a Canvas text field) and pick **Improve**, **Shorten**, **Expand** or **Simplify**. You choose one of the suggestions to replace your text.
- **Grammar & Style Check** — catches and fixes grammar and style issues.
- **SEO Generation** — suggests a meta title and description based on your content, in the SEO panel. For many pages at once, **SEO → Audit → Suggest fixes with AI** writes titles and descriptions for every page with a missing, short, long or duplicate one (up to 25 per run). Each suggestion is shown next to what the page has now; tick and edit what you want, then **Apply**. Nothing changes until you do, and applied changes are marked AI-assisted in the audit log.
- **Readability Check** — scores your content's reading ease with the standard Flesch Reading Ease and Flesch-Kincaid grade formulas (English text — other languages get the AI's estimate), plus specific flagged sentences and suggested fixes. Lives in the same SEO panel as the SEO generator; prose pages only, since a Canvas page has no single body of text to score.
- **Alt Text** — generates descriptive alt text for images, one at a time or in bulk for your whole media library (**Admin → Media → Auto alt text**). Bulk runs work through the library a few images at a time while the page shows progress — keep the tab open until it finishes.
- **Focal Point** — the ✨ button next to an image's focal point (in the media library, or on an Image block's settings) asks the AI where the subject is and sets the focal point for you.
- **Dictation** — the **Dictate** button on AI prompt boxes records from your microphone and types what you say (needs the Workers AI binding).

### Generate with AI
**Admin → Content → Generate with AI** — describe a single page or an entire small site in plain language, pick a tone, and NuxFlow builds it from your site's real Canvas blocks — including forms, post lists, membership plans, and images from your media library when your site has them.
- **Single page** — one prompt, one generated draft.
- **Full site** — NuxFlow first proposes a **plan**: a list of pages with titles, URLs, and descriptions. Edit it before anything is generated — rename or reorder pages, rewrite what each should contain, remove pages, or add your own. Then each page is generated in turn; keep the tab open while it runs (if you leave, the generation pauses — reopen it from **Recent generations** to resume where it stopped).
- **Review before publishing** — nothing goes live on its own. Every page lands as a draft, and the review screen lets you preview each one inline, open the full themed preview, **Regenerate** any page you don't like, discard pages, and then **Publish all** in one click.

### Change a page with AI
The **AI** button in the Canvas editor has two modes:
- **Change this page** — say what you'd like in plain words ("make the hero heading shorter", "add a testimonials section before the contact form", "remove the pricing section"). The AI changes only what you asked for and leaves everything else as it was. The changed blocks are outlined on the canvas with an **AI changed** label, and a list says what changed and why; click an entry to jump to that block.
- **New page** — describe a page and the AI writes it from scratch, replacing your blocks or adding the new sections after them.

Either way it's a suggestion until you decide: **Keep** it, **Try again**, or **Discard** it to get your page back exactly as it was. Nothing is saved while a suggestion is waiting (autosave pauses), so a change to a published page never goes live before you've looked at it. When you keep a suggestion, the save is marked **AI-assisted** in **Settings → Audit log**, with what you asked for — so your site's history shows the change was suggested by AI and approved by you. AI can make mistakes: always check a suggestion before keeping it.

The AI can't change site settings, the menu or the theme from here. If you ask, it says where to find them.

### Ask AI (the admin helper)
The **Ask AI** button at the top of every admin page (for authors, editors and admins) opens a helper you can talk to in plain words:
- **How do I…?** — "How do I add a contact form?", "Why aren't my emails sending?" It answers from this user guide and from your site's own setup checklist, and links you to the right screen.
- **Change the look and a few settings** (admins) — "switch my site to dark mode", "make the accent colour deep green", "use a serif font for headings", "hide the search button", "rename the site". Each suggestion is a card showing the setting as it is now and as it would be. For colours, fonts and light/dark mode, **Preview** shows your site with the change before anything is saved. Press **Apply** to make the change, and **Undo** to put it back.
- **Change a page** (editors and admins) — "make the hero on the home page shorter". The helper suggests the change, and **Open in the editor** opens that page with **Change this page with AI** ready to go, so you see the result on the page before keeping it.

The helper only ever suggests: nothing changes until you press Apply (or Keep in the editor). Every change you apply from it is marked **AI-assisted** in **Settings → Audit log**, with what you asked for, so your site's history shows you made the decision. It can't touch payments, email set-up, domains, people, plugins, backups, custom code or deleting anything; for those it explains the steps and links the screen. Conversations aren't saved: they last until you close the browser tab. AI can make mistakes, so check each suggestion.

### AI Image Generation
Generate an image from a text prompt (square, landscape, or portrait) from **Admin → Media → AI Image** — it's saved straight to your media library alongside your regular uploads. It uses OpenAI or Google Gemini when you've added one of their keys, otherwise Workers AI.

### AI-Powered Translation
See **Multilingual Support** above — the **Translate** button uses the same AI providers as everything on this page.

### Semantic Search
If your deployment has Vectorize configured (see [Installation](./installation.md#ai-providers)), the public **Search** page automatically falls back to AI-powered semantic matching whenever a keyword search comes up empty — so a search for "how do I reset my password" can still surface a page titled "Account recovery" even though the two share no exact words.

### Listen to This Article
Public prose pages and posts show a **Listen to this article** button that generates spoken audio on demand — a quick accessibility and convenience win, nothing to configure.

### Automatic Spam Filtering
Form and contact submissions pass Cloudflare Turnstile's bot check when it's set up, and comments a rate limit; NuxFlow also runs a background AI content check on anything that gets through, auto-flagging genuine spam or abuse as **Spam** so it doesn't clutter your moderation queue. This happens automatically in the background — nothing to configure, and it never delays or blocks a legitimate submission from being saved.

### Bot protection (Turnstile)

Cloudflare Turnstile checks that whoever fills in a form on your site is a person. Most visitors never see a puzzle. It covers your contact form and other forms, bookings, the mailing-list signup, the shop checkout and the first message in the chat bubble.

**Settings → Integrations → Cloudflare Turnstile** shows whether it's on:

- **"Your hosting already protects your forms from bots"**: your hosting provides the check. There's nothing to do.
- **"Your hosting's bot check doesn't cover your own domain"**: your site has moved to its own domain (like `www.bobsbakery.com`), which your hosting's check can't reach. Your forms still have a hidden spam trap and a rate limit. To add Turnstile too, follow the steps below.
- **No message**: enter a site key and secret key below to turn it on.

#### Turning it on for your own domain

You need a free Cloudflare account. Your domain doesn't have to use Cloudflare for anything else, and this takes about five minutes.

1. Sign up at [dash.cloudflare.com/sign-up](https://dash.cloudflare.com/sign-up), or sign in if you already have an account.
2. In the menu, open **Turnstile** (under **Protect & Connect** or **Application security**, depending on your dashboard) and click **Add widget**.
3. Give it a name, such as your site's name.
4. Under **Hostnames**, add your domain without `www.` or `https://`, for example `bobsbakery.com`. That also covers `www.bobsbakery.com`. Check the spelling carefully: if it doesn't match your site's address, the check can't load and nobody can send your forms.
5. For **Widget mode**, choose **Managed**, then click **Create**.
6. Cloudflare shows a **Site key** and a **Secret key**. Copy each one into the matching box in **Settings → Integrations → Cloudflare Turnstile** on your site, and click **Save changes**.
7. Open your contact form in a private browser window and send a test message. A small Cloudflare box appears near the Send button, and the message arrives under **Forms → Submissions**.

**If something goes wrong** (forms say "Spam check failed" when a person sends them), empty both boxes in Settings → Integrations and save. That turns the check off at once while you look at the hostname in Cloudflare. If you change your site's domain later, add the new domain to the widget's hostnames too.

### Chatbot
**Audience → Chatbot** (admins) puts a chat bubble in the corner of your site that answers visitors' questions. It answers from:
- your published, public pages and posts (you can limit it to some content types),
- your opening hours, address and contact details from **Settings → Business**, read live so they're never out of date,
- the questions and answers and other text you add under **Knowledge**. It uses your answers word for word, so add the questions people ask you most;
- documents you upload under **Knowledge → Document**: a price list, menu, brochure or policy as PDF, Word, Excel, OpenDocument, text, Markdown, CSV or a saved web page, up to 10 MB. Only the text is kept, not the file, and you can correct it afterwards. PDFs and Office files need Workers AI; a scanned PDF (pictures of text) can't be read.

New and changed pages are learnt within a minute or two by themselves. **Update now** does it straight away.

**Live details.** Some things are looked up the moment it answers, so it never quotes yesterday's price or a time that's gone (each can be switched off in Settings):
- the next few upcoming events, with their dates and places;
- the price and stock of a product it found a page for (when the shop is on);
- the next free times of an appointment service on a page it found.
It always sends visitors to the page to book or buy; it never books or orders anything itself.

**What it says.** Under **Settings** you give it a name, a greeting and up to four starter questions. You can also add your own instructions (tone, what to mention, how to talk about prices) and topics it won't discuss. By default it only answers from your site's information and says it doesn't know rather than guessing. Turn that off to let it use general knowledge too; it still never invents facts about your business. It replies in the language the visitor writes in, unless you choose **Always the site's language**. It never claims to have booked, ordered or sent anything: it gives information and links to your pages.

**Taking details.** When it can't help, or the visitor asks for a person, a quote or a booking, it offers a short form (name, email, optionally phone and a message). The details arrive in your **Inbox** under **Website chat**, with the conversation, and editors and admins are notified. Reply from the Inbox to email the visitor. You can also show a "Leave a message" link at all times, or never offer the form.

**Try it** lets you chat with it using the saved settings, even before the bubble is switched on. Those chats aren't kept. **Conversations** shows what visitors asked over the last 30 days; older conversations are deleted automatically. Mention the chat in your privacy policy.

**Making it better.** Visitors can give each answer a thumbs up or down. **Insights** shows the last 30 days (conversations, questions, details left, how many answers were rated helpful) and lists what needs a look: questions it couldn't help with, and answers marked not helpful. **Add an answer** saves your answer as a question and answer under Knowledge, and the chatbot uses it from then on; **Dismiss** takes one off the list. Any answer in **Conversations** has **Add a better answer** too.

**In a page.** The **Chat** block (in the Calls to action group) shows the same chat inside a page, such as a Contact or Help page, instead of the bubble. The bubble is hidden on that page. It shows nothing while the chatbot is switched off.

Good to know:
- The first message is protected by Turnstile when your site uses it.
- Each conversation has a message limit (20 by default) to keep costs predictable.
- On a hosting plan, the chatbot must be included in the plan, and its AI counts against **Chat AI credits a month** (about 3 credits an answer). With your own AI key in Settings → AI, answers use your key and aren't counted; learning your pages still runs on Workers AI.
- Without a Vectorize search index on the installation, it only knows your business details and live details.
- Developers: plugins granted `hook:chat.lead` are told when a visitor leaves their details (see the plugin docs).

### Stale Content Reminders
NuxFlow periodically checks for published content that hasn't been updated in a long time (180 days by default) and sends the original author an in-app notification suggesting a review — a nudge to keep older pages accurate, not an automated edit or unpublish of any kind.

---

## Security & Passkeys

NuxFlow supports state-of-the-art **Passkeys (WebAuthn)** for passwordless, highly secure biometrics-based authentication. This allows you to sign in instantly using Touch ID, Face ID, or external hardware security keys (e.g. YubiKeys).

### Enabling Passkeys for your Account
To register a passkey for passwordless sign-in:
1. Sign in, then open **My account**: click your name at the bottom of the admin menu, or go to `/account`.
2. Locate the **Passkeys & Passwordless Login** card. (Admins also find it under **Settings → Security**.)
3. Enter a memorable name for your device (e.g. "Work MacBook Pro", "Personal iPhone").
4. Click **Register Passkey**; your browser will trigger a secure system prompt to set up biometrics.
5. Once registered, your device will appear in the **Registered Passkeys** list. You can view, manage, or delete keys at any time.

**On an install with several sites**, passwords, passkeys and connected accounts aren't in a site's Settings. They're on your account page on the sign-in domain (for example `https://accounts.yourplatform.com/account`), and **Settings → Security** links to it. A passkey made there works on every site.

### Signing In with a Passkey
Once a passkey is registered:
1. Go to the NuxFlow login page at `/login`.
2. Click the **Sign in with Passkey** button.
3. Complete the native biometric or security key prompt. You will be authenticated instantly and redirected straight to the dashboard with zero typing required!

---

### Two-step sign-in

On your account page, **Two-step sign-in → Turn on** asks for your password, shows a QR code to scan with an authenticator app (Google Authenticator, 1Password, Authy and the like), and asks for one code to check it works. Then **save your backup codes**: if you lose your phone, each one lets you sign in once. From then on, signing in with your password also asks for the 6-digit code; tick **Don't ask again on this device for 30 days** on a computer you trust. Signing in with a passkey or with Google/GitHub doesn't ask, because those already prove it's you. You can make new backup codes or turn it off from the same card; both need your password and send you an email.

Site admins can also turn on **Require two-step sign-in for staff** under **Settings → General**, which requires editors and admins on that site to have an authenticator app or passkey set up before using the admin panel. If someone loses both their phone and backup codes, a **Super Admin** can reset their two-step sign-in from **Admin → Users**.

### Signed-in devices and your email address

**Signed-in devices** lists every browser signed in to your account, with when it was last used. **Sign out** ends one; **Sign out everywhere else** ends all but this one, on every site. If you see something you don't recognise, sign it out and change your password.

**Email address** changes the address you sign in with (the same on every site). We send a link to the new address and change it only when you click it, and we tell your current address straight away, so nobody can quietly move your account.

If you only ever signed in with Google or GitHub, **Set a password** (under Connected accounts) emails you a link to set one, so you can still get in if you disconnect them.

## People, roles and your account

### Admin → Users

**Users** (admins only) lists everyone with a role on the site. **Team** shows the people who work on it; **Members** shows visitors who signed up or joined a membership. Search by name or email.

- **Invite people**: enter their name and email and pick a role. A new person gets an invitation email saying who invited them and as what: they accept by choosing a password. Someone who already has an account they use gets the role straight away and an email saying they've been added.
- **Several people at once**: choose **Several people** in the invite window and paste up to 20 email addresses (one per line, or separated by commas; copied forms like `Jane Smith <jane@example.com>` work too). They all get the same role. Afterwards you see what happened to each address: invited, added, already on the site, or a problem to fix and try again on its own.
- **Roles**, from most to least access: **Admin** (everything, including settings, payments and inviting or removing people), **Editor** (all content, media, forms and bookings, and can publish), **Author** (their own drafts, which an editor publishes), **Viewer** (can look around the admin but not change anything) and **Member** (a visitor: members-only pages and their own account, never the admin). **What can each role do?** above the list shows the same summary, and the role picker describes the role you choose.
- Making someone an **Admin**, by invitation or by changing their role, asks you to confirm first, because an admin can change everything, including removing you.
- An invitation shows as **Invited** until it's accepted, for up to 14 days; the emailed link works for the same time. **Resend invite** sends a fresh link and restarts the 14 days. The person can also turn it down with the **decline** link in the email. Either way, whoever sent it gets a notification (Account → Notifications → Invitations).
- If your hosting plan is full when someone accepts, they don't get in yet: admins are told, and the invitation still works once there's room.
- **Remove** takes someone's role away on this site (their account stays, for any other site they use). A site always keeps at least one admin.
- **Leaving a site yourself**: open **My account** on the site and choose **Leave this site**. Your account stays, and anything you wrote stays on the site. If you're its only admin, you first pick someone on the team (who has accepted their invitation) to become admin. Members paying for a membership cancel it first, so billing stops. Admins get a notification when someone on the team leaves (Account → Notifications → People leaving).
- **Super admin** (the platform operator) can grant or revoke super admin from this page, for someone already on the team who has accepted their invitation.

### My account

Everyone has a **My account** page at `/account`. In the admin, click your name at the bottom of the menu.

- **Profile**: your name, photo, a short bio and a website. Your name and photo show on the posts you write, and posts show your bio and website in an "About the author" box. The same profile is used on every site, because accounts are shared. Your email address is how you sign in, so it isn't changed here.
- **Email and push notifications**: choose which notifications reach you by email or push.
- **Password, passkeys and connected Google or GitHub sign-in.**
- **Your data**: download everything the platform holds about you, or delete your account. Deleting asks you to have signed in within the last day; if not, it asks you to sign in again first.

### API keys

**Settings → API keys** (admins) makes keys for AI assistants (MCP) and the `nuxflow` command-line tool. Pick what a key may do, and when it expires. A key acts as the admin who made it, and stops working if they stop being an admin. **Revoke** a key to stop it straight away. The key is shown only once, when it's made.

**Connected apps.** Some AI apps connect without a key. You give them your site's address, they open an **Allow** page, and you choose what they may do. Anyone on the team (authors and above) can connect an app, and it works as them, within their role. **Settings → API keys → Connected apps** lists them with **Disconnect**. Admins see everyone's, and anyone else sees their own. You get an email whenever an app is connected to your account. If you didn't connect it, disconnect it. See the MCP guide for details.

---

## Social Login & Account Linking

If the site administrator has configured Google or GitHub OAuth credentials, you can sign in, and register, with either provider from the `/login` and `/register` pages. A button only shows for a provider that's set up.

### Signing in with Google or GitHub

On the login page, click the **Google** or **GitHub** button. You will be redirected to the provider to authenticate, then returned to the admin dashboard automatically.

- **New user:** if no account with your email exists, NuxFlow creates one and makes you a member of the site, but only when the site has public registration switched on (**Settings → General**). Otherwise the sign-in is refused.
- **Existing user:** if an account with your email already exists and its email address is confirmed, NuxFlow links the social login to it. (An unconfirmed account isn't linked, so nobody can claim an account by registering someone else's address first.)

### After onboarding with email & password

The onboarding wizard only supports email and password, so your initial admin account starts as an email/password account. After that, there are two ways to add Google or GitHub sign-in to it:

**Option 1 — Sign in with Google directly (automatic linking)**

Simply click **Google** on the login page. If the Google account's email matches your NuxFlow account email, NuxFlow automatically links them in the background and signs you in. From that point on you can use either method.

**Option 2 — Link manually from Settings**

If you want to link a social account whose email is *different* from your NuxFlow account email, or you prefer to do it explicitly:

1. Sign in with your email and password
2. Open **My account** (or, on an install with several sites, your account page on the sign-in domain)
3. Find the **Connected Social Accounts** card
4. Click **Connect** next to Google or GitHub and complete the OAuth flow

Once connected, the provider appears as **Connected** with the date it was linked. You can disconnect a provider at any time — but you cannot remove your last login method. If you have no password set, you must keep at least one social provider connected.

### If sign-in returns an error

If clicking a social button returns you to the login page with an error message, the most common causes are:

| Error | Meaning |
|---|---|
| "Registration is closed on this site" | The social email doesn't match an account, and the site doesn't take new sign-ups. Ask the site's owner for an invitation, or sign in with your password and connect the provider from My account. |
| "already connected to a different user" | That Google/GitHub account is already linked to another NuxFlow account. |
| "provider is not enabled" | The site administrator has not configured credentials for this provider. |

---

## Themes

You can change the visual appearance of your site from **Admin → Themes**.

- **Activate**: Switch to any installed theme immediately.
- **Preview**: Open a preview link before committing to a theme.
- **Edit CSS** (the pencil on a theme with CSS): change the theme's CSS by hand. The change is live as soon as you save. Links to outside files (`url(...)`, `@import`) are removed; fonts and images go through the font and media settings instead.
- **Layout regions**: a plugin that provides a header or footer block can replace the site's own header or footer. Pick it under **Header** or **Footer**. Only installed plugins that offer such a block are listed. With none chosen, the built-in header and footer are used.

The built-in Default theme is always available as a fallback. Additional themes can be installed as a zip package from the **Install theme** button or added to the codebase and deployed — see [Adding themes](#adding-themes-and-plugins) below.

---

### Visual Customizer

The **Visual Customizer** is a no-code, full-screen style editor with a live preview of your site running alongside the controls. It is the recommended way for non-technical users to style their site without editing CSS.

**To open it:** go to **Admin → Themes** and click **Open customizer** in the Appearance section.

The customizer is divided into a controls panel on the left and a live iframe preview on the right. Changes appear in the preview within a fraction of a second — no page reload required.

#### What you can control

| Section | Controls |
|---|---|
| **Appearance** | Colour scheme: Auto (follows each visitor's system), Light, or Dark. Light and Dark hide the colour toggle in the site header |
| **Colors** | Accent colour — buttons, highlights and icons in every block (and `--nuxflow-primary` for theme CSS). Link colour — links in posts and text blocks; leave it unset to keep the theme's |
| **Background** | Page background for Light mode and Dark mode separately. Leave blank to keep the theme's |
| **Typography** | Body font and Heading font — 16 Google Fonts across sans-serif, serif and monospace. Text size and Line spacing — body text of posts and text blocks. Heading weight (Light → Extra Bold, or the theme's) |
| **Shape** | Corner radius — buttons, cards, images and inputs across every block, from Sharp to Rounder |
| **Layout** | Section spacing — Compact / Normal / Spacious scales the space above and below every block (each block's own padding setting is multiplied by it). Article width — Narrow / Default / Wide sets how wide posts and text pages read; Canvas pages set their own widths |

Anything left at its default writes nothing, so your theme stays exactly as it is for that setting.

The Appearance, accent colour and the two fonts are the same settings as the **Global appearance** card on the Themes page — change them in either place and the other shows it.

#### Device preview

Use the **Desktop / Tablet / Mobile** toggle in the top bar to check how your site looks at each viewport. The iframe resizes to match a real device width.

#### Navigating the preview

The URL bar at the top of the preview panel lets you navigate to any public page on your site. Type a path (e.g. `/about`) and press **Enter** or click **Go**. Style changes follow you across page navigations.

#### Saving and publishing

Changes are applied to the live preview immediately but are **not** saved until you click **Publish** in the top-right corner. When you publish, a CSS theme file is created (or updated) and activated automatically, on top of the theme that was active — visitors see your new styles on their next page load. The preview is built the same way as the published page, so what you see is what visitors get.

If you later apply a starter site or activate another theme, the customizer's changes come off the live site. The customizer says so when you open it, and publishing again puts them back on top of the new theme.

The **Unsaved** indicator in the title bar reminds you when there are unpublished changes.

#### What the customizer cannot change

Canvas page sections (Hero, Features, CTA banners, etc.) store their background and text colours as individual block settings in the canvas editor, not as global CSS. To change the colour of a specific canvas block, open that page in the Canvas editor and update the block's colour settings directly.

---

### Appearance settings (advanced)

The **Global appearance** card at the bottom of the Themes page exposes the same colour scheme, accent colour, and body font controls as the Visual Customizer, plus a direct save button. Use the Visual Customizer for a live-preview experience; use this card when you just want to tweak one value quickly.

| Setting | What it does |
|---|---|
| **Colour scheme** | `dark` forces dark mode on all public pages; `light` forces light mode; `auto` follows each visitor's system preference |
| **Accent colour** | Colours every block's buttons, highlights and icons (it recolours the site's `primary` palette), and is injected as the CSS variable `--nuxflow-primary` for theme CSS to use. Also controls the active item highlight in the admin sidebar |
| **Body font** | Injects the chosen Google Font and applies it to the page body via `--nuxflow-font` (and Tailwind's `--font-sans`). Requests are loaded from `fonts.googleapis.com` |

These settings are separate from the active theme CSS file — you can set an accent colour without uploading or editing any CSS. If your theme CSS also hardcodes a colour, the theme's value takes precedence for those specific selectors.

---

### Business details and opening hours

**Admin → Settings → Business** (admins only) holds your address, phone number and opening hours. They're used in two places:

- the **Opening Hours** block on your pages, and
- the information search engines read on every page (schema.org LocalBusiness data), so Google can show your address, phone and hours in search results and Maps, and AI assistants can answer "is it open now?".

Pick the **Type of business** closest to yours (café, plumber, solicitor…). For each day, switch it on and set the times; use **Add hours** for a break in the day (for example 12:00–14:30 and 18:00–22:00), and **Copy to Tuesday–Friday** to fill in the week from Monday. For hours past midnight, set the closing time earlier than the opening time (18:00 – 02:00). Under **Holiday and special hours**, add days that differ from the usual week, such as bank holidays — closed all day, or different times. Past dates drop off by themselves.

Times are in your site's time zone (Settings → General). Anything you leave empty isn't published. This has its own **Save business details** button.

---

### Site logo

Upload a logo image to replace the site name text in the public navigation bar. Configure it at **Admin → Settings → Appearance → Site logo**.

- Accepted formats: PNG, SVG, JPG, WebP
- A transparent background (PNG or SVG) looks best on most themes
- Recommended height: 40–80 px; choose how tall it shows in the header (small, medium or large) under **Settings → Appearance**, and it scales down automatically on smaller screens
- Upload a new image with **Upload logo**, or remove the current logo with **Remove logo** — removing it reverts the header to displaying the site name as text

---

### Podcast

**Admin → Settings → Podcast** turns your posts into a podcast that Apple Podcasts, Spotify and other apps can follow.

1. Give the podcast a **title**, a **description**, the **host**, an **owner email** (Apple asks for it), a **category**, and **cover art**: a square image at least 1400 × 1400 pixels. Choose which content type holds the episodes (usually Posts), switch it on and save.
2. Upload each episode's audio (MP3 or M4A) to the **Media Library**.
3. In a post's editor, the **Podcast episode** panel picks the audio file and takes its length (`45:10`), episode and season numbers. Publish it.
4. Submit the feed address shown in Settings → Podcast (`https://your-site/podcast.xml`) to Apple Podcasts Connect and Spotify for Podcasters, once. New episodes then appear in the apps by themselves.

On your site, an episode's page has a **Play episode** button. It plays in a bar along the bottom of the screen that **keeps playing while visitors move around your site**, with a link back to the episode and a close button. Only published, public posts with an audio file are in the feed.

### Reading time and table of contents

Blog posts show how long they take to read ("5 min read") next to the date, worked out at 230 words a minute, and "Updated" with the date of the last change when a post was edited a day or more after it was published. Any post or page with three or more section headings (Heading 2 or Heading 3) gets an **On this page** list at the top that jumps to each section, and every heading has its own link (for example `/my-post#costs`) you can share. Turn any of these off at **Admin → Settings → Appearance → Posts and pages**.

---

### Custom code injection

Inject third-party scripts or HTML snippets into every public page without editing any files or redeploying. Configure it at **Admin → Settings → Appearance → Custom code**.

| Field | Where it is injected | Typical use |
|---|---|---|
| **Head code** | Before `</head>` | Analytics tags (GA4, Meta Pixel), early-loading scripts, custom font `<link>` tags |
| **Body code** | Before `</body>` | Live chat widgets (Intercom, Crisp), deferred scripts |

> **Security note:** only paste code from sources you trust. The HTML you enter here is injected verbatim into your public pages. It is skipped entirely on all `/admin` routes, and on the sign-in, registration, password-reset, account and setup pages.

For visitors in the UK, EU, EEA and Switzerland, this code waits until they accept optional cookies in the cookie banner (below). If your code sets no optional cookies (a font link, a verification tag) or brings its own consent tool, turn that off at **Admin → Settings → Cookies**.

---

### Cookie banner

Configure it at **Admin → Settings → Cookies**.

NuxFlow's own visitor stats set no cookies, so a site with no custom code doesn't need a banner and, by default, shows none. Once you add code in **Custom code** above, visitors in the UK, EU, EEA and Switzerland see a banner the first time they visit, and that code only runs for them after they accept. Everyone else gets the code straight away. The banner offers **Accept all**, **Reject optional** and **Choose** (analytics and marketing separately); rejecting is as easy as accepting, and nothing optional runs before a choice.

| Setting | What it does |
|---|---|
| **Automatic** (default) | Banner shown only to visitors in those countries, only while custom code is waiting for them |
| **Always** | Banner shown to every visitor until they choose |
| **Off** | Never shown — for a site with its own consent tool. Turn off the wait too, or your code never runs for those visitors |
| **Wait for consent before loading custom code** | On by default. Off loads your custom code for everyone straight away |
| **Wording** | The message, the three buttons and the policy link — write them in your site's language |

Visitors can change their mind at any time: **Cookie settings** in the footer (or a small button in the corner when the page has no such link) opens the banner again, and taking consent back reloads the page so the code stops. You can add your own link anywhere, for example a menu item pointing at `#cookie-settings`. Choices are remembered for six months, then the banner asks again. Each choice is recorded (what was chosen and when, nothing about who) and kept for 400 days, so you can show consent was asked for.

A page with its own **GDPR banner** block uses that instead of the site banner; both remember the same choice.

---

## Memberships & Payments

NuxFlow includes built-in membership and payment support. Manage it from **Admin → Memberships**.

**Tiers tab**: Create and manage membership tiers with a name, price, billing interval (monthly, yearly, or one-time, which gives access with no end date and is Stripe only), and a list of features shown to visitors. With Stripe configured, tiers are automatically synced on creation and update, with no manual product setup. Lemon Squeezy and Paddle need their product set up in their own dashboard first (see the [Payments Setup Guide](./payments-setup.md)).

**Subscribers tab**: View all active and historical subscriptions across Stripe, Lemon Squeezy, and Paddle, with their status and renewal date.

**Content gating**: In the content editor, the **SEO & Access** panel lets you restrict any page or post to `Members only` or a specific tier. Visitors who don't have the required membership see a paywall with available plans.

**Pricing page**: There is no hardcoded `/pricing` route. Instead, add the **Membership Pricing** canvas block to any canvas page (see [Canvas Page Builder](#canvas-page-builder) below). The block fetches your live membership tiers automatically — no content to maintain separately. You can place it at any URL, mix it with other blocks, and highlight a specific tier as "Popular" from the block settings.

**Members aren't team.** Anyone who signs up on your site, joins it, or buys a membership gets the **member** role. Members can read members-only content and manage their own account at `/account`, but never see the admin area or its data: drafts, the media library, or other people's pages. Visiting `/admin` sends them to their account page.

**Member account**: Subscribers can view their active plan and cancel at any time from `/account`. Anyone on a paid plan also gets a **Manage billing** button that opens the payment provider's own page for invoice history and payment method updates.

To accept payments, configure at least one payment provider in **Admin → Settings → Payments**. The checkout flow is fully handled server-side; no payment provider credentials are exposed to the browser. See the [Payments Setup Guide](./payments-setup.md) for full instructions.

---

## Canvas Page Builder

Canvas is a visual drag-and-drop page builder built into NuxFlow. It adds a **Canvas** editor mode to any page or post, letting you build layouts from blocks without writing code.

Available blocks include Hero sections, Text, Image, **Gallery**, **Carousel**, Video (supporting YouTube, Vimeo, and Cloudflare Stream), **Video gallery**, **Audio**, **File**, **Search**, Columns, **Container**, Feature grids, Testimonials, CTA banners, Buttons, Spacers, Accordions, Pricing Tables (static, for arbitrary marketing copy), **Membership Pricing** (live tier grid wired to the checkout flow), **Posts**, **Events Calendar**, **Class Passes**, Contact Form, Form, **Signup box**, **Before & After**, **Logo Strip**, **Map**, **Opening Hours**, **Menu**, **Google Reviews**, **Availability Calendar**, **Book an Appointment**, **Products**, **Product**, **Chat** (the website chatbot on the page), **GDPR Banner**, **Footer**, and **HTML**. Each block has a settings panel for configuring its content, appearance, and **per-device visibility** (hide or show on desktop, tablet, or mobile).

#### Reusing layouts: Saved sections, Global blocks, and Templates

- **Saved sections**: save any block or nested container to your site's library so you can insert it on other pages as an independent copy.
- **Global blocks**: turn a block into a synced global block so editing it in one place updates every page that uses it.
- **Templates & Duplicate**: save a whole Canvas page as a reusable template, duplicate any block or page in one click, or copy/paste blocks between pages with standard keyboard shortcuts.

The **HTML** block takes your own HTML, including `<iframe>` embeds such as a map or a booking widget that gives you an iframe code. Scripts and `<style>` tags are removed, so embeds that need a `<script>` (many Calendly and Typeform snippets, for example) won't work there: put the script in **Settings → Appearance → Custom code** instead, or use the provider's iframe version.

#### Linking to a block

Every block's settings panel ends with an **Anchor** field. Give a block a name such as `pricing` and you can link straight to it: `/your-page#pricing`, in a button, a menu item or another page.

#### Lists of posts, events and products

The **Posts**, **Events Calendar**, **Products**, **Product**, **Class Passes** and **Google Reviews** blocks are filled in on the server, so what they list is part of the page search engines read. Prices, stock and passes are checked again in the visitor's browser, since they can change between visits.

#### Nesting blocks

**Columns** and **Container** are layout blocks that hold other blocks inside them, rather than fixed text. Drag any block from the picker (or drag an existing block) into a column or into a Container to nest it — a column can hold an Image, a Button, another Text block, or even another Columns/Container block, to any depth. Container also has its own background colour, padding, and max-width settings, making it useful for grouping a section of blocks with shared framing.

If you reduce a Columns block from 4 columns to 2, the blocks in the hidden columns aren't deleted — they reappear if you switch back to 4 columns.

#### Undo and redo

The Canvas toolbar has undo/redo buttons, and the standard keyboard shortcuts work too: **Ctrl+Z** (**Cmd+Z** on Mac) to undo, **Ctrl+Shift+Z** (or **Ctrl+Y**) to redo. Structural changes — adding, deleting, duplicating, or moving a block — are each a single undo step. Typing in a text field groups into one undo step per pause, so undo doesn't require reverting one keystroke at a time. These shortcuts are automatically disabled while a text field has focus, so they never interfere with normal typing or that field's own undo history.

#### Gallery block

The **Gallery** block shows your photos as **Masonry** or **Rows** (whole, uncropped photos) or a **Grid** (every photo cropped to the same shape). Click **Add from library** to add a whole folder at once, or paste a single image URL. Each photo can have alt text and a caption. You can also set the columns, the gap, rounded corners, and whether visitors can download the photos. The [Photography & Portfolio Guide](./photography.md) covers every setting.

Enable **Open lightbox on click** to let visitors view images full-screen. The lightbox supports keyboard navigation (← → arrow keys, Escape to close) and shows a position counter when the gallery has more than one image.

#### Menu block

A café's or restaurant's menu. Add each dish under **Dishes** with its name, a description, the price as you want it shown (`£9.50`) and any dietary labels: **V** vegetarian, **VG** vegan, **GF** gluten free, **DF** dairy free, **N** contains nuts, **H** halal, **S** spicy (type them like `VG, GF`). Type a **Section** (Breakfast, Mains, Drinks) on the first dish of each section only, and the dishes below it follow it until the next section starts.

Choose one or two columns. A key to the labels you've used appears underneath (turn off **Explain the dietary labels underneath** if you'd rather not), with an optional note such as "Please tell us about any allergies when you order." The menu is also given to search engines as a schema.org menu, with each dish's price and which diets it suits. Set **Currency** to your three-letter currency code (GBP, EUR, USD) for that.

#### Google Reviews block

Shows your star rating, how many reviews you have and up to five recent reviews, straight from your business's Google listing, with a **See all reviews on Google** link. Set it up once in **Admin → Settings → Business → Google reviews**:

1. Find your business's **Place ID** with Google's Place ID finder (it starts `ChIJ`).
2. In your own Google Cloud account, switch on **Places API (New)**, create an **API key** restricted to that API, and paste it in. It's stored encrypted.

Google charges each look-up to that account. NuxFlow asks at most once an hour and shows the same answer to every visitor in between, so a small business pays pennies a month, usually inside Google's free allowance. Google decides which five reviews it returns; they're shown as written, with Google's name on them, as its terms require.

#### Book an Appointment block

For one-to-one bookings: a massage, a consultation, a lesson. Visitors pick a day, see the times that are free, and book one. No account is needed. Put one block on a page per service (an hour's massage, a half-hour call), and set it up in the block's settings:

- **What is being booked**, its **length**, and how often start times are offered (every 30 minutes, every hour…).
- **Where**: an address, or something like "Online video call". It's shown on the block and in every email and calendar file.
- **Video call link** (Zoom, Google Meet, Teams…): sent in the booking email, the reminder and the calendar file once the time is booked. It's never shown on the page, so only people who've booked get it.
- **Show times in each visitor's own time zone**: for online appointments with people in other countries. The booking box shows the free times on the visitor's own clock (they can switch back to yours), and their booking emails give both times, such as "Tue 4 Feb, 14:00 – 15:00 GMT (09:00 – 10:00 EST your time)". Leave it off for appointments in person.
- **Gap after each appointment**: time kept free to tidy up or travel.
- **Notice needed** and **how far ahead** people can book.
- **Price**: leave it blank for a free booking. A price is paid by card through Stripe (set up in **Settings → Payments**, webhook included), and **Refund if cancelled at least … hours before** sets your cancellation rule.
- **Approve each booking yourself**: for work you want to check before you say yes (a photo shoot, a job you need to quote for). Bookings become *requests*: see **Bookings you approve** below.

Your hours are shared by every Appointment block: set them in **Admin → Settings → Appointments**. Either use your opening hours from **Settings → Business** (holiday hours included) or set separate appointment hours, and add **days off** for holidays. **At most … appointments a day** caps how many can be booked online on one day, all services together (0 means no limit); once a day has that many it shows no free times. Bookings you add yourself in **Admin → Appointments** can go over it. Times are always in your site's time zone, and two appointments never overlap, whichever block they were booked from.

How a booking goes through:
- **Free:** the visitor gets an email with a link to confirm. The time is kept for them for 15 minutes; if they don't confirm, it's free again. (With no email provider set up, bookings are confirmed straight away.)
- **Paid:** the visitor pays straight away. The time is kept while they're paying; if a payment arrives after the time has gone to someone else, it's refunded automatically.
- Once booked they get an email with an **Add to my calendar** link and a link to cancel, plus a reminder the day before (not when they booked less than 12 hours ahead: the booking email does that job). To change when it goes out, or add a second reminder closer to the time, use **Reminder emails** in Settings → Appointments. Their appointments also show on **My bookings** (`/booking/my`).
- **Follow-up email** (Settings → Appointments, off until you switch it on): a thank-you sent a set number of hours after each appointment ends, in your own words if you like. Add your Google or Trustpilot review link and the email's button asks for a review (with a Book again link underneath); without one, the button is **Book again**. It isn't sent for cancelled appointments, or for ones that ended more than two days before you switched it on. Because it invites people back, UK and EU law treats it as marketing: the booking form has a box to say no to it, and every one has a link to stop them (mail apps show their own Unsubscribe button too). Someone who says no gets none after any later appointment either, but still gets emails about their bookings. When you add a booking yourself, ask, and tick **Don't send the follow-up email** if they'd rather not have it.

**Bookings you approve.** With **Approve each booking yourself** switched on, the block tells visitors that bookings are requests, and the button says **Request** instead of **Book**. A request goes through the same steps as a booking (the visitor confirms their email address, or pays), and then waits for you:
- The time is kept for them, so nobody else can book it, and the visitor gets a "We've got your request" email with a link to withdraw it.
- You get an **Appointment requests** notification, and **Admin → Appointments** shows how many requests are waiting. Each one has **Approve** and **Decline** buttons.
- **Approve** books it: the visitor gets the usual booking email with **Add to my calendar**, then the reminders. Any intake form answers are saved at this point.
- **Decline** frees the time and emails them to say you can't do it, with a link to choose another time. You can add a message of your own (say, a date that would work).
- **Paid services** take the payment when the request is made. Declining, or the visitor withdrawing before you've approved, refunds it in full whatever your cancellation rule. The rule applies only once you've approved.
- A request you haven't answered by the time it was due to start is cancelled automatically, refunded if they paid, and the visitor is told.

You see every booking in **Admin → Appointments**, and get a notification for each new one. From there you can also add a manual booking for a customer, confirm pending bookings, block specific hours or days off, or copy your private staff calendar `.ics` feed to sync appointments into Apple Calendar, Google Calendar, or Outlook. The feed shows your clients' names and contact details, so if the link gets into the wrong hands, press **Make a new link** (admins): the old one stops working, and you add the new one to your calendar. Going the other way, paste your own calendar's private iCal address (Google's "Secret address in iCal format", iCloud's public calendar link, or Outlook's published ICS link) under **Import busy times**: anything you're busy with there can't be booked. Repeating meetings, time zones and all-day events are all understood, and the calendar is checked again every hour, so a meeting you add today blocks its time within the hour (press **Sync now** to do it at once). Events marked "free" in your calendar don't block anything. Cancelling a booking there always refunds what was paid and emails the customer. To ask questions before a booking (a health questionnaire, a waiver), choose a form under **Form to fill in when booking** in the page's **Appointments** panel in the editor; answers go to that form's Submissions once the appointment is confirmed.

#### Availability Calendar block (holiday lets)

Shows the coming months (six by default) with booked nights crossed out, so guests can see when your property is free before they get in touch. Put it on the property's page. Once the page has been saved with the block on it, an **Availability** panel appears in the editor's sidebar with three parts:

- **Booking sites.** Paste each listing's calendar *export* link: on Airbnb it's under Availability → Connect calendars → Export calendar; on Booking.com, Rates & availability → Sync calendars → Export. Vrbo and most other sites have the same thing. NuxFlow fetches each one every hour and shows its booked nights. **Sync now** fetches them straight away. If a calendar can't be read, the panel says why, and the nights it had before stay in place.
- **Your own blocked dates.** Direct bookings, your own stays, maintenance. Choose the first night and the day the guests leave (that day stays free for the next arrival). The note is only for you.
- **Send your dates to the booking sites.** Copy this link and add it to Airbnb and Booking.com as an *imported* calendar, so your own blocked dates close those nights there too. It only carries the dates you added yourself, not the other sites' bookings (each site already sends its own). Keep it private.

**Taking enquiries.** Switch on **Let visitors pick dates and send an enquiry** in the block's settings, and set the **Minimum stay** and **Most guests**. Visitors then click their arrival day and the day they leave on the calendar (booked nights can't be chosen, though they can leave on the day the next guests arrive), fill in their name, email, number of guests and an optional message, and send it. The enquiry arrives in **Inbox** under **Holiday-let enquiries**, marked as a lead, and editors get a notification (you can turn these off on your account page under **Holiday-let enquiries**). Reply from the Inbox to confirm the dates and price. Nothing is booked or held by the enquiry, so if you say yes, add the dates under **Your own blocked dates**. NuxFlow checks the dates again when the enquiry is sent, in case they were booked in the meantime.

Booking sites usually refresh imported calendars every few hours, so a booking taken on one can take a little while to close the dates on the others. Visitors only see which nights are taken, never notes or which site a booking came from. A translated page shows its original's calendar.

A site backup keeps the booking-site links and your own blocked dates; the booking sites' nights come back at the next hourly sync. Restored onto another site, the page gets a new **Send your dates** link, so paste that into Airbnb and Booking.com again (the restore reminds you).

#### Opening Hours block

Shows your week's opening hours with an **Open now** / **Closed** badge that tells visitors when you close or next open, worked out in your site's time zone. Today's row is highlighted, and upcoming holiday hours are listed underneath. The hours come from **Admin → Settings → Business** (below), so every Opening Hours block on the site shows the same thing — change them in one place. The block's settings only choose what to show: the badge, holiday hours, the address, and the phone number.

#### Before & After block

Shows two photos of the same thing — a room before and after work, a garden, an edit — with a slider visitors drag to compare them. It works with a mouse, a finger or the keyboard. Choose a **Before photo** and an **After photo** (use two photos of the same shape, taken from the same spot), give each a short description for screen readers, and optionally change the labels, where the slider starts, and a caption.

#### Logo Strip block

A row of logos — clients, partners, or accreditations such as Gas Safe or NICEIC. Add the logos like Gallery photos, set their height, and choose **Show in grey** for a calmer look (each logo turns to colour when pointed at). Use transparent PNG or SVG logos for the best result.

#### Map block

Shows a map of an address or the area you work in. Type the **Address or place**, and pick how close to zoom in (around 14 for a street, 9–10 for a whole area you serve). Use **Note under the map** for something like "We cover York and 20 miles around." Google Maps is used by default and needs no API key. OpenStreetMap is the alternative, and needs the latitude and longitude (right-click the spot on openstreetmap.org and choose **Show address** to get them).

By default the map is only loaded when a visitor clicks **Show map**, so nothing is fetched from Google or OpenStreetMap — and no cookies are set — just for opening your page. Turn that off if you'd rather the map show straight away. There's always an "Open in Google Maps" link underneath.

#### Carousel block

The **Carousel** block displays a rotating image slider — popular for hero banners and product showcases. Add images via the Images field in the settings panel, same as the Gallery block.

| Setting | Description |
|---|---|
| **Aspect ratio** | 16:9 (default), 21:9 (cinematic), 4:3, or 1:1. |
| **Autoplay** | Automatically advances slides. Enabled by default. |
| **Autoplay interval (ms)** | How long each slide stays on screen before advancing (only shown when Autoplay is on). |
| **Loop back to start** | When enabled, the carousel wraps from the last slide back to the first (and vice versa). When disabled, the arrows disable themselves at the first/last slide. |
| **Show prev/next arrows** | Toggles the click-through arrow controls. |
| **Show dot navigation** | Toggles the row of dots below the slider for jumping to a specific slide. |
| **Rounded corners** | Rounds the slider's corners. |

Visitors can also swipe on touch devices, or use the ← → arrow keys after clicking/tapping into the carousel. Autoplay pauses automatically while a visitor is hovering over the slider. With a single image, the carousel renders that image statically with no arrows, dots, or autoplay.

#### Image block lightbox

The **Image** block also has an **Open lightbox on click** toggle. When enabled, clicking the image opens it in the same full-screen lightbox — useful for hero shots or detail images where you want to offer a closer view.

#### Video block

The **Video** block embeds a video player on a Canvas page. Paste a URL from YouTube, Vimeo, or Cloudflare Stream into the **Video URL** field — the block detects the source automatically and renders the correct player.

| Setting | Description |
|---|---|
| **Video URL** | YouTube, Vimeo, or Cloudflare Stream URL. |
| **Aspect ratio** | 16:9 (default), 4:3, 1:1, or 9:16. |
| **Caption** | Optional text below the player. |
| **Autoplay** | Starts playback on page load. Enable **Muted** alongside this to ensure browsers allow it. |

To use a Cloudflare Stream video, go to **Admin → Media → Videos**, open the video's **Manage** panel, and click the copy icon next to the Stream URL. Then paste that URL into the Video block.

> For a full vlogger and videographer walkthrough — including when to choose Cloudflare Stream over YouTube, the upload flow, and gating video behind a membership — see the **[Video & Vlogging Guide](./video.md)**.

> For a full photography portfolio walkthrough — including EXIF display, focal point setup, the blog grid layout, and the image sitemap — see the **[Photography & Portfolio Guide](./photography.md)**.

To use Canvas on a piece of content, open the content item and switch the editor mode to **Canvas editor** using the toggle at the top of the editor.

---

## Blog

The public blog index is available at `/blog`. It lists all published posts with their title, excerpt, featured image, and publication date. Only items of the **Post** type are listed: pages such as About or Contact never appear there or in the site-wide RSS and Atom feeds. (A category or tag feed lists everything tagged with that term, matching its archive page.)

Visitors can switch between two display layouts using the toggle in the top-right corner of the page:

- **List view** — a single column with large featured images and excerpts. Good for text-heavy writing.
- **Grid view** — a responsive card grid (1 column on mobile, 2 on tablet, 3 on desktop) where each card shows a 4:3 cropped version of the featured image. Good for photography-driven content.

The chosen layout is saved to the visitor's browser and persists across page loads.

> Set a **Featured image** on each post in the editor's sidebar. Posts without one show a placeholder in grid view.

---

## Forms and the contact form

All forms live under **Admin → Forms**, and every form's messages are collected in its own **Submissions** inbox. There are two ways to put a form on a page:

- **Contact Form block** — a ready-made form asking for name, email, subject and message. Its messages go to the **Contact Form** entry in Admin → Forms, marked **Built-in**. Its fields are fixed; it's created automatically the first time someone uses it.
- **Form block** — any form you build in Admin → Forms with **New form**: dates, choices, file uploads, signatures and more. Use it when you need to ask different questions, such as a booking enquiry.

Submissions are protected by a hidden "honeypot" field that catches most bots, Cloudflare Turnstile spam detection (when configured), a rate limit, and AI moderation when an AI provider is set up — anything it flags is moved to **Spam** automatically, and you're not emailed about it.

### Form settings

Under the questions in the form builder:

- **Status**: **Live** (visitors can fill it in), **Draft** (hidden while you build it) or **Closed** (no new submissions). New forms start as Live.
- **Form address**: the short name, such as `quote-request`, that a **Form block** uses to show this form. It's also shown, with a copy button, in the Forms list. Each form on a site has its own.
- **Message after submitting**: what visitors see once they've sent the form. Leave it empty for "Thank you! Your submission has been received."
- **Or send people to a page**: a page on your site (such as `/thanks`) or a full https:// address to go to instead of the message.
- **Autoresponder email**: optionally send an automatic confirmation email back to the visitor (when the form includes an email field) with your own subject and message.

Answers are checked when they're sent: an email field must hold an email address, a number field a number, a date field a date, and a choice must be one of the listed answers.

In the Forms list you can also **Duplicate** a form (the copy starts as a draft) or **Delete** it (admins only — this deletes its submissions and any uploaded files too).

### Steps and conditional questions

Long forms, such as a quote request, are easier to fill in a page at a time. In the form builder, add a **Step (new page)** field where a new page should start, and give it a heading ("About your property"). Visitors then see one step at a time with **Next** and **Back** buttons and "Step 2 of 3" at the top. **Next** won't move on until that step's required questions are answered. Use the arrows on each field to put the fields in order.

Any question can be shown only when an earlier answer matches. Select the question, turn on **Show only when…**, and pick the earlier question, a condition (**is**, **is not**, **contains**, **is filled in** or **is empty**) and the answer. For example, show "Boiler make and model" only when "Service" is "Boiler repair". A question that's hidden isn't required, and if a visitor answered it and then changed their mind, that answer isn't kept. The same rules are checked again when the form is sent.

### File uploads

A **File upload** field lets visitors send photos, PDFs or documents with their message — a picture of the job for a quote, a CV, a signed form. Each field takes up to 5 files of up to 10 MB each (25 MB per message in all). Photos from iPhones (HEIC) are fine; web pages, scripts and SVG drawings are refused.

- Files are kept **privately** on your site's storage: only people with the Editor role or higher can open them, from the message in the Submissions inbox. They're never on a public link.
- They count towards your site's storage. If storage is full, the visitor is asked to send their message without files, and the site's admins get a notice.
- File uploads need file storage (R2). Without it, visitors who attach a file are asked to send their message without it.

### The submissions inbox

Open a form's inbox from the **Submissions** count in the Forms list (the badge shows unread messages).

- **Inbox** shows unread and read messages; **Unread**, **Archived** and **Spam** narrow it down, and **All** shows everything.
- Click a message to read it — this marks it as read. From there you can **Reply** by email, **Mark unread**, **Archive**, **Mark spam**, or **Move to inbox** again.
- Admins can **Delete** a message, with any files sent with it. Use this when someone asks for their details to be removed.
- **Export CSV** downloads every message in the current view, with the form's field labels as column headings.

To receive email notifications when a message arrives, set a **Notification email** in **Admin → Settings** (the contact form), or in the form's own settings (forms you build). The email lists each answer under its question, and replying to it answers the sender when the form asked for their email.

---

## Navigation menus

Build your site's menus at **Admin → Navigation**. A menu goes in one of three places: the **header**, the **footer** or a **sidebar**. Giving a menu a place takes it from whichever menu had it before, so each place shows one menu.

- **Add an item**, linking to:
  - **Page or post**: any of your content (pages, posts, events, products or your own content types). Pick the type and search by title. The link follows the item if you rename it, and it's hidden while the item isn't published.
  - **Category or tag**: a category or tag's archive, or the page listing all of them.
  - **Address**: a path on your site (`/about`), a section of a page (`#contact`), another website, `mailto:` or `tel:`. The **Home**, **Blog** and **Search** buttons fill in the common ones.
  - **Heading only**: a label like "Services" that opens a drop-down instead of going to a page. Put links under it; it isn't shown until it has some.

  Items can open in a new tab.
- **Buttons**: tick **Show as a button** on a top-level link with no drop-down (like "Book now") and the header shows it as a button in your theme colour. The footer and sidebar show it as an ordinary link.
- **Edit an item**: the pencil next to it changes its link, label, tab and where it sits.
- **Icons and search engines**: any item can show a small **icon** before its label (phone, mail, basket, calendar and so on). A link to another website can be marked **Don't vouch for it** (`nofollow`) or **Paid or sponsored** (`sponsored`), so search engines don't count it as your recommendation.
- **Who sees it**: show an item to everyone (the usual), or only to **signed-in** visitors ("My bookings"), **signed-out** visitors ("Join"), or **members** with an active membership. It appears a moment after the page loads, because pages are shared by every visitor. This only tidies the menu: the page it links to stays open to anyone with its address — keep a page for members in its own settings.
- **Nesting**: choose **Where** to put an item in another item's drop-down, one level deep. An item with its own drop-down stays at the top level.
- **Order**: drag items to reorder them, or use the arrow buttons next to each item.
- On your site, the menu link for the page a visitor is on is highlighted, and so is the drop-down it sits in.
- **Long header menus**: when the header menu doesn't fit across the screen (lots of items on a small laptop), it folds into the menu button, as on a phone, and comes back when there's room.
- **Sidebar**: beside the page on wide screens, and below the page on phones and tablets.
- **Keyboard**: <kbd>Esc</kbd> closes an open drop-down, the phone menu or the language list.
- **Languages**: on a page in another language, links go to that language's translation automatically. To translate the labels too, make a menu for that language (see [Multilingual Support](#multilingual-support-i18n)). The copy button on a menu in the list **duplicates** it: pick the language, and the new menu starts with every link of the original, ready to translate.
- **A menu inside a page**: the **Links** block (in a Canvas page) shows any menu, including one with no place on the site: a row of links, a list with headings over their links, or buttons. Handy for a services index or links to a page's sections. The menu is still edited in **Admin → Navigation**, and the block follows your changes. Items set to show only to some visitors aren't shown in the block.
- **Cookie settings**: the footer shows this link by itself while the site counts views or the cookie banner applies. On a page where the footer is hidden, a small button in the corner does the same job. To put it somewhere else too, add a link to `#cookie-settings`.

The built-in footer shows your copyright line (or your own footer text from **Settings → Appearance**). In the footer menu, an item with links under it becomes a **column** headed by its label (use **Heading only** for a heading that isn't a link, such as "Company" or "Help"); single links sit beside the copyright line.

---

## Comments

Visitors can comment on posts; switch comments off site-wide or set them to **auto-close after N days** in **Settings → General**, or switch them off for one item in its editor's settings.

- **Who can comment**: signed-in people, or guests who give a name and email address. A page that's for members only keeps its comments for members too.
- **Approval**: comments from your team are published at once; everyone else's wait in **Admin → Comments → Pending**, and editors get a notification. **Approve**, **Spam** or **Trash** each one; **Delete** removes it for good.
- **Finding comments**: search by text or name, and each tab shows how many it holds.
- **Spam**: an AI check (when AI is set up) moves obvious spam to the Spam tab by itself, and comments are rate-limited.

---

## Inbox and email addresses

NuxFlow can receive email for your site: messages arrive in **Admin → Inbox** (editors and up).

- **Addresses**: add them at **Admin → Inbox → Addresses**, such as `hello@` or `support@`. `*` catches everything sent to an address you haven't added. Each address can also forward a copy to another mailbox (that mailbox must be verified with Cloudflare first).
- **Sorting**: each message is labelled lead, support, other or spam (by AI, when it's set up). Change the label from the message if it got it wrong; **Not spam** moves it back.
- **Replying**: reply from the message; the answer goes from the address the mail arrived at, to the sender (or to their Reply-To address, if they set one). When the message was also sent to other people, tick **Reply all** to copy them in, and you can type up to 3 more addresses under **Copy in**. A reply goes to at most 10 people: it's for answering a conversation, not for sending to a list (use **Mailing list** for that).
- **Deleting an address** stops new mail arriving there; what it already received stays, marked "Deleted address". The **Website chat** address holds your chatbot's enquiries and can't be deleted.
- **Post by email**: on your account page, **Post by email** gives you a private address; email it from your own account address and the message becomes a draft post (photos included).

### Sending email

Password resets, invitations, receipts and notifications are sent through the email provider set at **Settings → Email**: Cloudflare (recommended, built in), Resend, Brevo or ZeptoMail. **Send test email** checks the setup (it goes to you or someone on your team). Mailing-list emails need Resend, Brevo or ZeptoMail.

### Browser notifications (push)

**Settings → Push** creates the VAPID keys browsers need, then both signed-in members (on their account page) and anonymous visitors (via the site's push banner) can allow notifications for things like new posts and broadcasts.

- **iOS (iPhone & iPad)**: NuxFlow serves a per-site `/manifest.webmanifest` so visitors can add your site to their Home Screen; the push banner shows a quick "Share → Add to Home Screen" tip on iOS Safari.
- **Large broadcasts**: sending a broadcast from **Settings → Push** delivers in bounded concurrent waves and automatically paginates across both signed-in and visitor subscribers, showing separate counts for each.
- Pages published in bulk (a WordPress import, a restored backup, a starter site) don't send "new post" notifications, so subscribers aren't sent one for every imported post. **Regenerate keys** only if they leaked: everyone has to allow notifications again.

---

## Backup, restore and content importers

All backup and import tools live at **Admin → Import** (admins).

- **Download backup**: one `.zip` of your site: pages and posts with their authors and comments, categories, menus, forms, redirects, settings, media files and folders, themes, plugins, team roles, memberships and products. People's own records (orders, bookings, form entries, subscribers, inbox messages) and page history stay out. Tick **Include passwords and API keys** only when moving the site to another install, and keep that file safe.
- **Automatic scheduled backups**: enable daily or weekly backups to your site's R2 bucket with a configurable retention count, run an on-demand snapshot at any time, and download or delete past backups from the history list.
- **Restore**: upload a backup `.zip` (or the `.json` inside it). Choose what to restore and what to do when something already exists (keep it, replace it, or keep both with the old one renamed). Restored pages keep their authors when those people are on this site's team.
- **WordPress & Squarespace import**: export from WordPress (**Tools → Export → All content**) or Squarespace (WordPress `.xml`) and upload the WXR file. Posts, pages, categories, tags, comments, menus, redirects, and images come across in batches, safe to run again; media needs file storage set up first.
- **Ghost, Medium/Substack, Markdown & CSV importers**: import directly from a Ghost JSON export, a Medium/Substack `.zip` archive, a folder/zip of `.md` files (with YAML frontmatter), or a `.csv` spreadsheet mapped to any built-in or custom content type.

---

## Notifications

The bell at the top of the admin shows what's happened on your site: new orders, bookings, inbox email, client picks, comments waiting for you and more. It checks for new ones every minute. Click a notification to open what it's about, or **Mark all read** to clear the count.

Each notification type can also reach you by **email** and **push** (a browser notification). Choose which under **My account → Email and push notifications**: every switch there applies to that type on this site. Security alerts (a new sign-in, a password or passkey change) are always emailed.

---

## Mailing list and signup popup

**Admin → Mailing list** (admins only) collects email addresses from visitors who want to hear from you. There are two ways to ask:

- **Signup popup**: a small prompt that appears while someone is reading. Turn it on under **Mailing list → Signup popup**.
- **Signup box block**: an inline form you place on any Canvas page (Add block → Forms → **Signup box**). Use it if you'd rather not have a popup at all. It works whether the popup is on or off.

### How the popup behaves

Most popups are annoying because they cover the page seconds after you arrive. NuxFlow's version is set up to avoid that:

- By default it's a **small box in the corner**, not a window over the whole page. On phones it's always a small bar at the bottom of the screen, because Google ranks pages with full-screen mobile popups lower.
- By default it appears **once the visitor is reading**: part-way down a page (50% unless you change it), or on the second page they open. You can choose **when they go to leave** instead (the mouse heads for the tabs or close button; on touch screens it falls back to the reading rule) or **after a number of seconds**.
- It never appears to signed-in people, to anyone who has already signed up, on admin and account pages, or on any page you list under **Never show on these pages**.
- When the cookie banner is showing, it waits until the visitor has answered it, so the two never stack.
- Once closed, it stays away for 30 days (you can change this).

### Offering something in return

Under **After signing up** you can add a discount code, a download link, or anything else you want to give people for joining. It's only shown after they sign up (and confirm, with double opt-in), so it can't be found without joining.

### Double opt-in and email providers

With **double opt-in** on, new subscribers get an email with a confirmation link. They're only added once they click it and press **Yes, subscribe me**. This keeps mistyped and fake addresses off your list, and some countries (such as Germany) expect it.

Mailing-list email is **only ever sent through a third-party provider**: Resend, Brevo or ZeptoMail, set up in **Settings → Email**. It's never sent through Cloudflare Email Sending, because Cloudflare only allows transactional email. Without a third-party provider, double opt-in can't be turned on and people are added straight away.

### Looking after the list

- The **Subscribers** tab shows everyone who has signed up, filtered by *Subscribed*, *Waiting to confirm* or *Unsubscribed*. The figures at the top show how many people saw the popup and how many signed up from it over the last 30 days.
- **Export CSV** downloads the list, for example to import into a newsletter service.
- From each row's menu you can **Resend confirmation email**, **Unsubscribe** someone (they stay on record as having left), or **Delete** them completely if they ask for their data to be erased.
- Every signup records the consent wording the person agreed to, the page they signed up on, and when.
- Unsubscribe links (`/mailing-list/unsubscribe`) take people off the list at once, and support one-click unsubscribe in mail apps.

### Copying subscribers to Brevo

To send newsletters with Brevo, enter a **Brevo list ID** under **Copy to Brevo**. Confirmed subscribers are added to that Brevo contact list and removed when they unsubscribe. This uses the Brevo API key from Settings → Email. If a copy fails, a warning icon appears next to that person on the Subscribers tab.

NuxFlow doesn't send newsletters itself yet.

---

## Plugins

The **Admin → Plugins** page manages dynamic third-party plugins. NuxFlow does not use bundled plugins — all built-in features (Canvas, Contact Forms, Memberships, HTML embeds) are part of core.

**Dynamic plugins** run as isolated Cloudflare Workers spawned on demand from code stored in KV. They can be uploaded and activated from the dashboard without redeploying your site — a capability unique to the Cloudflare Workers platform.

A dynamic plugin bundle consists of up to three parts:

- **Server module**: a self-contained ES module that exports a `fetch` handler (`export default { async fetch(request) { ... } }`). It receives requests forwarded to `/_nuxflow/ext/{pluginId}/...`.
- **Block definitions** (`blocks.json`): plain-data Canvas block metadata — name, icon, fields — read directly by NuxFlow, never executed.
- **Client bundle**: an ES module that exports a `renderBlock(blockId, vue)` function returning the Vue component for a given block id. This runs inside a sandboxed `<iframe sandbox="allow-scripts">` for each rendered block instance — never in the main app, and never with access to a visitor's session or cookies.

For a complete guide to building and deploying your own dynamic plugin, see the **[External Plugin Development Guide](./plugins.md)**.

---

## Adding Themes and Custom Plugins

### Dynamic plugins (no redeploy required)

To install a dynamic plugin, build it with the NuxFlow CLI and run `nuxflow plugin deploy` — or go to **Admin → Plugins** and use the **Upload plugin** button to paste a pre-built bundle directly.

Plugins are installed by their authors with the `nuxflow` command-line tool (or uploaded by an admin); nothing is installed from npm by the site itself.

A new plugin arrives switched off. **Enable** shows what it asks to do, in plain words: for example storing its own data, reading your published pages, writing drafts, using AI, notifying admins, knowing who's signed in, connecting to a named website, or hearing about events such as a new form submission. It gets only what you approve. If an update asks for something new, the plugin is switched off until an admin approves again; its settings and stored data are kept. Plugins never get your database, passwords, payment details or other secrets.

An author deploys with an API key from **Settings → API keys** that has **Install and remove plugins** (or **Upload and update themes**) ticked.

### Themes (no redeploy required)

Themes are CSS files uploaded through **Admin → Themes → Install theme**. Switching themes is instant and does not affect live visitors until **Activate** is clicked.

Some themes bundle starter content (sample pages) with images. Those need file storage: if none is connected yet (the status card at the top of **Admin → Settings → Media** tells you), the theme won't install until it is. If an image still fails to upload (for example, your storage allowance is full), you'll see a warning after install listing which ones.

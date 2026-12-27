# Privacy & GDPR Compliance Guide

NuxFlow is designed with privacy by default so site owners can meet GDPR, UK GDPR, ePrivacy, UK PECR, and Global Privacy Control (GPC) obligations without fragile third-party plugins.

---

## 1. Cookies & Browser Storage Inventory

NuxFlow's built-in visitor statistics use Cloudflare Analytics Engine and set **zero cookies**, store **no IP addresses**, and record **no user identifiers**.

**Visitors can switch them off.** The script that counts views reads the page address and the referring page from the browser, so it falls under the UK's PECR even without cookies. Since February 2026 PECR allows simple statistics without consent, provided visitors are told and have [a simple way to object](https://ico.org.uk/for-organisations/direct-marketing-and-privacy-and-electronic-communications/guidance-on-the-use-of-storage-and-access-technologies/what-are-the-exceptions/). While a site counts views, every page therefore has a **Cookie settings** link in the footer (or a small button in the corner if there is no footer) with a **Visitor statistics** switch. Once it is off, that browser sends no views. Tell visitors about it in your privacy policy; the generator's text already does.

### Cookies Set by NuxFlow

| Cookie Name | Purpose | Category | Expiry |
| --- | --- | --- | --- |
| `nuxflow_consent` | Stores the visitor's cookie consent choices (`analytics`, `marketing`, `consentId`, `policyVersion`, `ts`). | Strictly Necessary | 6 months |
| `better-auth.session_token` (or `__Secure-` / `__Host-`) | Authenticated session on the sign-in / accounts origin. | Strictly Necessary | Session / 7 days |
| `__Host-nuxflow_site` (or `nuxflow_site`) | Site-scoped authenticated session on a site's domain. | Strictly Necessary | 7 days (sliding) |
| `__Host-nuxflow_auth_state` | Short-lived CSRF/state cookie during sign-in handoff. | Strictly Necessary | 10 minutes |
| `nf_unlock_<itemId>` | Signed proof that a visitor unlocked a password-protected page. | Strictly Necessary | 30 days |
| `__nuxflow_preview` / `__nuxflow_theme_preview` | Admin-only draft/theme preview cookies. | Strictly Necessary | Short-lived |
| `nuxflow-admin-primary` / `nuxflow-admin-neutral` | Admin accent and surface colours. Only set for someone who picks a colour in the admin, never for site visitors. | Functional | 365 days |
| `nuxflow_push_dismissed` | Remembers that the visitor closed the browser-notifications prompt. | Functional | 30 days |

### Browser `localStorage` & `sessionStorage` Keys

| Key | Storage | Purpose |
| --- | --- | --- |
| `nuxflow:cart` | `localStorage` | Shop basket items (never sent until checkout). |
| `nuxflow_signup` / `nuxflow_signup_session` | `localStorage` / `sessionStorage` | Remembers mailing list popup dismissal or subscription state. |
| `nuxflow_chat_token` / `nuxflow_chat` | `localStorage` / `sessionStorage` | Random visitor chat token and active conversation state. Only set once the visitor sends a message. |
| `nuxflow_no_stats` | `localStorage` | Remembers that the visitor switched visitor statistics off. |
| `nuxt-color-mode` | `localStorage` | Remembers light/dark theme preference. |
| `nuxflow:checkout:last` | `sessionStorage` | Current tab's pending Stripe checkout ID. |
| `blog-layout` | `localStorage` | Visitor's preferred blog grid/list layout. |

---

## 2. Consent Management & Script Gating

- **Geo-Targeted or Global Banner:** Configure in **Admin → Settings → Cookies** (`Automatic` for EEA/UK/CH when custom code waits for consent, `Always` for all visitors, or `Off` if using an external CMP).
- **Granular Categories:** Under **Admin → Settings → Appearance → Custom code**, place analytics scripts in **Analytics code (head)** and marketing pixels in **Marketing code (head)**, or tag individual scripts in general Head/Body code with `data-consent="analytics"` or `data-consent="marketing"`.
- **Server-Side Holding:** Held-back scripts are wrapped in inert `<template>` tags in SSR HTML and only promoted client-side once matching consent is granted. Edge page caching (`u` / `r` variants) ensures unconsented visitors never receive a consented render.
- **Global Privacy Control (GPC):** Enabled by default (`respectGpc: true`); when `navigator.globalPrivacyControl` is true and no prior choice exists, optional categories are automatically opted out.
- **Withdrawal:** The footer includes a **Cookie settings** (`#cookie-settings`) link whenever the banner applies or the site counts views. A choice is remembered for six months, then the banner asks again. Revoking any previously granted category automatically reloads the page so scripts stop running.
- **Article 7(1) Proof of Consent:** Every choice is logged anonymously in `consent_logs` with a random `consentId`, `policyVersion` hash, and timestamp (no IP address or PII). View and export CSV under **Admin → Settings → Privacy & GDPR**.

---

## 3. Third-Party Embeds & Fonts

- **Google Fonts Proxy (Default On):** Selected Google Fonts are fetched server-side and served from `/_nuxflow/fonts.css` and `/_nuxflow/font-file`, preventing visitors' IP addresses from being sent to Google. Toggle in **Admin → Settings → Privacy & GDPR**.
- **Maps (`CanvasBlockMap`):** Default `clickToLoad: true` shows a local placeholder until the visitor clicks **Show map**. The placeholder says whose map loads and that it may store cookies.
- **Videos (`CanvasBlockVideo`):** YouTube uses `youtube-nocookie.com` and Vimeo uses `dnt=1`. Both load only when the visitor presses **Play video**, unless **Load only when clicked** is switched off on the block. This includes blocks saved before that setting existed.
- **Posts (`render-tiptap.ts`):** YouTube and Vimeo videos and **Embed** items always wait for a press. RSS readers, and browsers without JavaScript, get a link instead.
- **Video gallery:** shows thumbnails (loaded from the video platform, which sees the visitor's IP address) and starts a player only when one is pressed.
- **What still loads at once:** a YouTube or Vimeo **background video** in the Hero block, and an `<iframe>` you paste into the HTML block. Under UK and EU rules these need the visitor's consent if they store anything. For a background video, use Cloudflare Stream instead.

---

## 4. Automated Data Retention

A nightly scheduled task (`prune-old-data` at `03:00 UTC`) enforces retention automatically:

- **Audit logs & Email send logs:** 90 days (configurable via `NUXT_AUDIT_LOG_RETENTION_DAYS`).
- **Website chatbot conversations & messages:** 30 days.
- **Spam inbox emails (+ R2 attachments), Spam form submissions (+ R2 files), Spam/Trash comments:** 30 days.
- **Unconfirmed RSVPs & Appointments:** 7 days.
- **Unconfirmed mailing list signups:** 30 days.
- **Expired/cancelled unpaid orders:** 90 days.
- **Cookie consent proof logs (`consent_logs`):** 400 days.
- **Expired sessions & verification tokens:** Pruned nightly.
- **Optional Per-Site Retention:** In **Admin → Settings → Privacy & GDPR**, you can set retention windows (30–3650 days) for **Form submissions**, **Past bookings & RSVPs**, and **Client gallery picks**.

---

## 5. Data Subject Rights (GDPR Articles 15–20)

- **Self-Service (Registered Users):** On `/account`, users can edit their profile (name, phone, bio, website, email with verification), download a full JSON export (`GET /api/v1/account/data-export`), or permanently delete their account (`DELETE /api/v1/account`), which cancels active memberships, deletes uploaded form files from R2, removes mailing list subscriptions (including Brevo), redacts comments/form answers, and scrubs IP/user-agent metadata.
- **Admin DSAR Tool (Guests & Customers):** In **Admin → Settings → Privacy & GDPR**, admins can search by email across all site-scoped tables (forms, comments, mailing list, RSVPs, appointments, class passes, orders, chatbot leads, inbox messages), export a complete JSON package, or erase/anonymize records in one audited action.
- **Marketing emails:** The mailing list has an unsubscribe link in every message. The thank-you email after an appointment (off by default) counts as marketing too: people can say no when they book, and every one has a link to stop them.
- **Complaints:** Since 19 June 2026, UK organisations must give people a clear way to raise a data protection complaint, acknowledge it within 30 days and tell them the outcome. The generated policy says how to complain, using the privacy contact email you set; answering is up to you.
- **Privacy Policy Generator:** Generate a tailored, editable `/privacy` page reflecting your site's active features and controller details from **Admin → Settings → Privacy & GDPR**.

---

## 6. Subprocessors Overview

Depending on which features you enable, personal data may be processed by:

- **Cloudflare** (Workers, D1, R2, KV, Stream, Vectorize, Turnstile, Email Sending). The database, files and KV can be [stored in the EU](./installation.md#storing-your-data-in-the-eu) if that's chosen at install, or per pool on a [hosting platform](./pools.md#what-an-eu-pool-covers)
- **Payment Providers** (Stripe, Lemon Squeezy, Paddle)
- **Email & Newsletter Providers** (Resend, Brevo, ZeptoMail)
- **AI Providers** (Cloudflare Workers AI, OpenAI, Anthropic, Google Gemini, DeepSeek, or self-hosted Ollama)

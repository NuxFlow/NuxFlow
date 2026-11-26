# Payments & Memberships Setup

NuxFlow has built-in support for subscription memberships, content gating, [paid class bookings](#paid-event-bookings-and-class-passes) and [paid appointments](#paid-appointments). It connects to your choice of payment provider — Stripe, Lemon Squeezy, or Paddle — all configured through the admin dashboard with no code changes required.

---

## Overview

| Feature | Details |
|---|---|
| Providers | Stripe, Lemon Squeezy, Paddle (one or more simultaneously) |
| Billing intervals | Monthly, yearly, one-time (Stripe only) |
| Free tiers | Supported — no provider required |
| Content gating | Per-page: public / members-only / specific tier |
| Auto-sync | Stripe: Tier creation/update automatically creates products and prices. Lemon Squeezy/Paddle: Requires manual variant/product mapping |
| Webhooks | All three providers supported; subscriptions updated in real time |
| Member portal | **Manage billing** on `/account` opens the provider's own billing page, for all three providers |

---

## Step 1 — Create membership tiers

Go to **Admin → Memberships → Tiers** and click **New tier**.

Fill in:

- **Name** — displayed on the paywall and in the subscriber table
- **Price** — set to `0` for a free tier (no provider needed)
- **Currency** — ISO 4217 code, e.g. `USD`, `EUR`, `GBP`
- **Interval** — `Monthly`, `Yearly`, or `One-time` (Stripe only; it gives access with no end date)
- **Free trial (days)** — optional trial period for Stripe subscriptions before the first charge
- **Allow promotion codes** — enables Stripe's promotion-code box on Checkout for Stripe tiers
- **Features** — bullet points shown to visitors on the paywall

If Stripe is configured when you save, NuxFlow automatically creates the matching product and price. The tier card will show a **Synced** badge when this succeeds.

**Important for Lemon Squeezy & Paddle:** These providers do not support auto-sync. You must manually create the Product/Variant (or Product/Price, for Paddle) in their respective dashboards first, then edit your Tier in NuxFlow and paste the **Lemon Squeezy Variant ID** or **Paddle Price ID** (`pri_...` — not the Product ID) into the tier's settings.

---

## Step 2 — Configure a payment provider

Go to **Admin → Settings → Payments** and fill in the credentials for at least one provider.

### Stripe

| Setting | Where to find it |
|---|---|
| **Secret key** | [Stripe Dashboard → Developers → API keys](https://dashboard.stripe.com/apikeys) — use the `sk_live_...` key in production, `sk_test_...` for testing |
| **Webhook secret** | Created in the next step |

#### Set up the Stripe webhook

1. In the Stripe Dashboard open **Workbench** (under Developers) → **Webhooks** tab → **Create an event destination**. Choose events from **Your account** and the **Snapshot** payload style (not Thin: NuxFlow reads the full event), and **Webhook endpoint** as the destination type.
2. Set the endpoint URL to:
   ```
   https://yourdomain.com/api/v1/memberships/webhooks/stripe
   ```
3. Select these events:
   - `checkout.session.completed`
   - `customer.subscription.created`
   - `customer.subscription.updated`
   - `customer.subscription.deleted`
   - `checkout.session.expired` and `charge.refunded` (for the shop, paid event bookings, class passes and paid appointments)
4. After saving, copy the **Signing secret** (`whsec_...`) and paste it into **Settings → Payments → Stripe Webhook Secret**.

> [!WARNING]
> **Stripe Sandboxes (2025+ UI):** If you are testing with a Stripe Sandbox, ensure that your NuxFlow `sk_test_...` Secret Key and your Webhook Destination are created in the **exact same Sandbox**. An API key from the default test mode will not trigger webhooks in a newly created Sandbox.

NuxFlow verifies the HMAC signature on every webhook. Requests with an invalid or missing signature are rejected with HTTP 400.

---

### Lemon Squeezy

| Setting | Where to find it |
|---|---|
| **API key** | [Lemon Squeezy → Settings → API](https://app.lemonsqueezy.com/settings/api) |
| **Store ID** | The numeric ID shown in the URL when you view your store |
| **Webhook secret** | Created in the next step |

#### Set up the Lemon Squeezy webhook

1. In Lemon Squeezy go to **Settings → Webhooks → Add webhook**.
2. Set the URL to:
   ```
   https://yourdomain.com/api/v1/memberships/webhooks/lemonsqueezy
   ```
3. Set a **Signing secret** (generate a random string — at least 32 characters).
4. Enable these events:
   - `subscription_created`
   - `subscription_updated`
   - `subscription_resumed`
   - `subscription_cancelled`
   - `subscription_expired`
5. Paste the signing secret into **Settings → Payments → Lemon Squeezy Webhook Secret**.

NuxFlow verifies the HMAC-SHA256 `X-Signature` header on every request.

---

### Paddle

| Setting | Where to find it |
|---|---|
| **API key** | [Paddle Dashboard → Developer tools → Authentication](https://vendors.paddle.com/api-keys) |
| **Vendor ID** | Your numeric Paddle vendor ID, shown in **Developer tools → Authentication** |
| **Webhook secret** | Created in the next step |

#### Set up the Paddle webhook

1. In the Paddle Dashboard go to **Developer tools → Notifications → New destination**.
2. Set the URL to:
   ```
   https://yourdomain.com/api/v1/memberships/webhooks/paddle
   ```
3. Enable these events:
   - `subscription.created`
   - `subscription.updated`
   - `subscription.activated`
   - `subscription.resumed`
   - `subscription.paused`
   - `subscription.canceled`
4. After saving, open the notification destination's details and copy its **secret key** (`pdl_ntfset_...`) into **Settings → Payments → Paddle Webhook Secret**.

NuxFlow verifies the HMAC-SHA256 signature in the `Paddle-Signature` header, keyed by this secret (not a public/private keypair — Paddle notification destinations don't have one).

---

## Step 3 — Add a pricing page (canvas block)

There is no hardcoded `/pricing` route in NuxFlow. Instead, you embed your live membership tiers anywhere on your site using the **Membership Pricing** canvas block.

1. In the admin go to **Content → New page** and set the slug to `/pricing` (or any path you prefer).
2. Switch the editor to **Canvas editor** and add the **Membership Pricing** block from the block picker (search for it, or look under **Selling & booking**).
3. In the block settings panel you can configure:

| Setting | Description |
|---|---|
| **Section title** | Heading displayed above the tier cards |
| **Subtitle** | Supporting text below the heading |
| **Button label** | CTA text on each tier card (default: "Get started") |
| **Highlight tier name** | Exact name of one tier to visually promote as "Popular" |
| **Show "Already a member?" link** | Toggle the account management link at the bottom |
| **Background / text colour** | Section-level colour overrides |
| **Padding** | Vertical and horizontal spacing around the block |

The block fetches your active tiers live from the database — there is no content to manually enter. Add, rename, or archive a tier in **Admin → Memberships → Tiers** and the pricing page reflects the change immediately.

Because it is a canvas page you can place the block anywhere: between a hero and a FAQ accordion, inside a two-column layout, or on multiple pages simultaneously.

---

## Step 4 — Gate content

In the content editor, open the **SEO & Access** panel (right sidebar) and set **Access** to one of:

| Value | Who can view |
|---|---|
| **Public** (default) | Everyone |
| **Members** | Any subscriber with an active subscription |
| **[Tier name]** | Only subscribers on that specific tier |

Visitors without access see a paywall with your available tiers and a subscribe button.

---

## Step 5 — Test the flow

Use your provider's test mode to verify end-to-end:

**Stripe test flow:**
1. Use a Stripe test API key (`sk_test_...`) and the test webhook secret.
2. Create a tier — it auto-syncs to Stripe in test mode.
3. Click **Subscribe** on the paywall while logged in.
4. Complete the Stripe Checkout using card number `4242 4242 4242 4242`.
5. Stripe fires `checkout.session.completed` → NuxFlow activates the subscription.
6. Reload the gated page — it should now be accessible.

**Lemon Squeezy test flow:**
1. Use a [Lemon Squeezy test store](https://docs.lemonsqueezy.com/help/getting-started/test-mode) (available automatically without identity verification).
2. Create a Product and Variant manually in the Lemon Squeezy dashboard.
3. Edit your Tier in NuxFlow and paste the **Lemon Squeezy Variant ID** (e.g. `12345`).
4. Complete the LS checkout with a test card (e.g. `4242 4242 4242 4242`).
5. LS fires `subscription_created` → NuxFlow activates the subscription.

**Paddle test flow:**
1. Use a [Paddle sandbox account](https://developer.paddle.com/concepts/sandbox) (`sandbox-api.paddle.com` credentials, separate from live).
2. Create a Product and Price manually in the Paddle sandbox dashboard.
3. Edit your Tier in NuxFlow and paste the **Paddle Price ID** (e.g. `pri_...`).
4. Click **Subscribe** on the paywall while logged in — NuxFlow creates a Paddle transaction via the API and redirects to Paddle's hosted checkout.
5. Complete checkout with a [Paddle test card](https://developer.paddle.com/concepts/payment-methods/credit-debit-card#test-cards) (e.g. `4242 4242 4242 4242`).
6. Paddle fires `subscription.activated` → NuxFlow activates the subscription.

---

## Paid event bookings and class passes

Visitors can pay for a place on an event or buy a block of sessions without an account. **This works with Stripe only.** Lemon Squeezy and Paddle set their prices in their own dashboards, which doesn't suit a price per event. To create events and passes, see [Events System](./user-guide.md#events-system) in the User Guide.

Paid booking stays closed until the site has both the Stripe **secret key** and the **webhook secret**. Without the webhook, someone could pay and never get their place.

The Stripe webhook also needs the `checkout.session.expired` and `charge.refunded` events from the list above. If your webhook was set up before you used bookings, add them:

- `checkout.session.expired` frees a held place when an abandoned checkout expires. Without it, the place stays held until the hourly sweep after the hold runs out.
- `charge.refunded` keeps a booking, pass and its order correct when you refund from the Stripe Dashboard.

There is nothing to sync: NuxFlow sends each price to Stripe at checkout, so no products or prices need creating there.

**Test it in Stripe test mode:**
1. Use your `sk_test_...` key and the test webhook's signing secret.
2. Give an event a price and a capacity, and publish it.
3. Book a place as a visitor, using card number `4242 4242 4242 4242`. The attendee list should show it as confirmed and paid.
4. Cancel from the link in the confirmation email. Before the cut-off, the refund should appear in Stripe.
5. Start another booking and leave Stripe Checkout without paying. The place should be free again once the session expires, about 30 minutes later.
6. Buy a class pass, then book a class with it through the emailed link. The pass should show one session fewer.

Refunds go back to the original card. Credits go back on the pass.

---

## Paid appointments

A **Book an Appointment** block with a price takes payment by card through Stripe when the visitor books (see [Book an Appointment block](./user-guide.md#book-an-appointment-block) in the User Guide). It uses the same Stripe keys and webhook as event bookings, with the same events (`checkout.session.completed`, `checkout.session.expired`, `charge.refunded`), so there's nothing extra to connect. Like bookings, it stays closed until the site has both the secret key and the webhook secret.

- The time is kept while the visitor is at Stripe Checkout (about 30 minutes). If they leave without paying, it's free again when the session expires.
- If a payment arrives after the time has gone to someone else, it's refunded automatically and the visitor is emailed.
- A visitor's own cancellation is refunded if it's made at least the block's **Refund if cancelled** hours before. Cancelling from **Admin → Appointments** always refunds.
- A full refund made in the Stripe Dashboard cancels the appointment.

To check it end to end in Stripe test mode: book a paid time, pay with a test card, and confirm the "Booked" email arrives and the booking shows in **Admin → Appointments**. Then cancel it from the email's link and check the refund appears in Stripe.

## The shop

The shop uses the same Stripe keys and webhook as memberships and bookings: there's nothing extra to connect. It needs `checkout.session.completed`, `checkout.session.expired` and `charge.refunded` in the webhook's events (step 2 above). Turn it on and set it up in **Sales → Shop**; see the **[Shop Guide](./shop.md)**.

## Orders

Every one-off payment on the site (a shop order, a paid booking, a paid appointment, a class pass, a membership bought in one go) is recorded as an order in **Sales → Orders** (admins only), where you can refund all or part of it. Subscriptions aren't orders; they stay under Memberships. Refunds made in Stripe's dashboard are shown there too. Details are in the [User Guide](./user-guide.md#orders).

## Subscription management

### Members

Members can view and manage their subscription from `/account`:

- **Active subscription**: plan name, renewal date, included features.
- **Manage billing** (paid subscriptions, all three providers): opens the provider's own billing page for invoice history and payment method updates.
- **Cancel subscription**: available for all providers. Access continues through the end of the period already paid for; the provider's own end-of-period webhook is what finally marks the subscription cancelled in the background.

### Admins

**Admin → Memberships → Subscribers** shows a live table of all subscriptions with their provider, status, tier, and renewal date.

---

## Frequently asked questions

**Can I use multiple providers at once?**
Yes. Configure more than one if you like, but visitors don't choose between them. Checkout uses the provider the tier is set up with, and if a tier is set up with several, the first in this order: Stripe → Lemon Squeezy → Paddle.

**What happens when I change a tier's price?**
NuxFlow creates a new product/price in the provider (matching Stripe's own behaviour). Existing subscribers remain on the old price until they cancel and re-subscribe. The **Subscribers** tab shows which tier each subscriber is on.

**Can I offer a free tier alongside paid ones?**
Yes. Free tiers (price = 0) skip the payment provider entirely and activate immediately on click. Members on a free tier can still access gated content.

**What if a webhook fails?**
NuxFlow returns HTTP 200 on success or 400/503 on permanent errors. Providers retry on network-level failures. If a subscription state gets out of sync, you can manually check the subscription in your provider dashboard — the status will reconcile on the next webhook delivery.

**Do I need a paid Cloudflare Workers plan for payments?**
NuxFlow itself needs the Workers Paid plan ($5 a month), whichever features you use: the Free plan's CPU limit is too tight for it. Payments don't add any further Cloudflare cost.

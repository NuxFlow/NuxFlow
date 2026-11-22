// What a site's pages need set up before some of their blocks show anything. A starter can
// carry pages but not products, membership tiers, class passes, opening hours or payment
// keys, so after installing one (and on Admin → Starter sites) the admin is shown what to
// finish, with a link. Import-free: the server works the list out, the admin page draws it.
// Server side: server/utils/starters/setup-needs.ts.

export type SetupNeedKey =
  | 'shop'
  | 'memberships'
  | 'class-passes'
  | 'payments'
  | 'business-hours'
  | 'appointment-hours'
  | 'google-reviews'
  | 'availability'

export interface SetupNeedInfo {
  key: SetupNeedKey
  title: string
  /** What to do, in plain words. */
  help: string
  /** Admin page that does it. */
  to: string
  /** The blocks that need it. */
  blocks: readonly string[]
}

/** In the order they're shown. */
export const SETUP_NEEDS: readonly SetupNeedInfo[] = [
  {
    key: 'shop',
    title: 'Add your products',
    help: 'Switch on the shop and add a product or two, then choose one in any single-product block. Until then the product lists say "No products to show yet."',
    to: '/admin/shop',
    blocks: ['canvas-products', 'canvas-product'],
  },
  {
    key: 'memberships',
    title: 'Create your membership tiers',
    help: 'The membership block lists your tiers. Add at least one (free or paid) and it fills in.',
    to: '/admin/memberships',
    blocks: ['payments/memberships'],
  },
  {
    key: 'class-passes',
    title: 'Put a class pass on sale',
    help: 'The class passes block lists the passes you sell. Until you add one it says none are on sale.',
    to: '/admin/class-passes',
    blocks: ['canvas-class-passes'],
  },
  {
    key: 'payments',
    title: 'Connect Stripe to take payments',
    help: 'Products, paid memberships and class passes need your Stripe secret key and webhook secret.',
    to: '/admin/settings?tab=Payments',
    blocks: ['canvas-products', 'canvas-product', 'payments/memberships', 'canvas-class-passes'],
  },
  {
    key: 'business-hours',
    title: 'Add your opening hours and address',
    help: 'Opening hours blocks stay hidden from visitors until your hours are filled in.',
    to: '/admin/settings?tab=Business',
    blocks: ['canvas-hours'],
  },
  {
    key: 'appointment-hours',
    title: 'Set the hours people can book',
    help: 'Appointment blocks offer times within your opening hours, or the hours you set for appointments. With neither, no times are offered.',
    to: '/admin/settings?tab=Appointments',
    blocks: ['canvas-appointment'],
  },
  {
    key: 'google-reviews',
    title: 'Connect your Google reviews',
    help: 'Add your Google Places key and your business\'s place on the Business tab. Until then the reviews block is hidden.',
    to: '/admin/settings?tab=Business',
    blocks: ['canvas-google-reviews'],
  },
  {
    key: 'availability',
    title: 'Fill in your availability calendar',
    help: 'Open the page with the calendar and follow your Airbnb or Booking.com calendar, or mark booked nights yourself. Until then every night shows as free.',
    to: '/admin/content',
    blocks: ['canvas-availability'],
  },
]

/** One thing still to set up, with the pages (titles) whose blocks need it. */
export interface SetupNeed {
  key: SetupNeedKey
  title: string
  help: string
  to: string
  pages: string[]
}

/** Every block type any need looks for. */
export const SETUP_NEED_BLOCK_TYPES: readonly string[] = [...new Set(SETUP_NEEDS.flatMap(n => n.blocks))]

/** The block types used anywhere in a Canvas document (nested blocks included). */
export function blockTypesIn(content: unknown): Set<string> {
  const found = new Set<string>()
  const walk = (value: unknown, depth: number) => {
    if (depth > 20 || !value || typeof value !== 'object') return
    if (Array.isArray(value)) {
      for (const v of value) walk(v, depth + 1)
      return
    }
    const v = value as Record<string, unknown>
    if (typeof v.type === 'string') found.add(v.type)
    for (const child of Object.values(v)) if (child && typeof child === 'object') walk(child, depth + 1)
  }
  let doc = content
  if (typeof doc === 'string') {
    try {
      doc = JSON.parse(doc)
    } catch {
      return found
    }
  }
  walk(doc, 0)
  return found
}

// What this site still has to set up before some of its published pages' blocks show
// anything (products, tiers, passes, hours…). Shown when a starter finishes installing and on
// Admin → Starter sites. The rules and wording are in shared/lib/starter-setup.ts.
import type { H3Event } from 'h3'
import { and, count, eq, or, sql } from 'drizzle-orm'
import { availabilityBlocks, availabilityFeeds, classPasses, contentItems, membershipTiers, products } from '@nuxflow/db/schema'
import type { BusinessInfo } from '@nuxflow/canvas/business'
import { useDb, type Db } from '../db'
import { resolveSetting, resolveStringSetting } from '../settings'
import { getBusinessInfo } from '../business'
import { isShopOn } from '../shop'
import { bookingPaymentsReady } from '../class-passes'
import { APPOINTMENT_SETTINGS_KEY } from '../appointments/shared'
import { GOOGLE_PLACES_KEY_SETTING } from '../google-reviews'
import { parseAppointmentSettings } from '../../../shared/lib/appointments'
import {
  SETUP_NEEDS,
  SETUP_NEED_BLOCK_TYPES,
  blockTypesIn,
  type SetupNeed,
  type SetupNeedKey,
} from '../../../shared/lib/starter-setup'

/** Pages named per need — enough to find them, not a full list. */
const MAX_PAGES_NAMED = 3

const hasAnyHours = (hours: Record<string, unknown[]> | undefined) =>
  !!hours && Object.values(hours).some(slots => slots.length > 0)

async function rowsExist(query: Promise<{ n: number }[]>): Promise<boolean> {
  return ((await query)[0]?.n ?? 0) > 0
}

/** Whether each need is already met on this site. Only asked for needs some page has. */
async function isMet(event: H3Event, db: Db, siteId: string, key: SetupNeedKey, business: () => Promise<BusinessInfo | null>): Promise<boolean> {
  switch (key) {
    case 'shop':
      return (await isShopOn(event))
        && rowsExist(db.select({ n: count() }).from(products).where(eq(products.siteId, siteId)))
    case 'memberships':
      return rowsExist(db.select({ n: count() }).from(membershipTiers)
        .where(and(eq(membershipTiers.siteId, siteId), eq(membershipTiers.isActive, true))))
    case 'class-passes':
      return rowsExist(db.select({ n: count() }).from(classPasses)
        .where(and(eq(classPasses.siteId, siteId), eq(classPasses.isActive, true))))
    case 'payments':
      return bookingPaymentsReady(event)
    case 'business-hours':
      return hasAnyHours((await business())?.hours)
    case 'appointment-hours': {
      const settings = parseAppointmentSettings(await resolveSetting(event, APPOINTMENT_SETTINGS_KEY))
      return settings.useOpeningHours ? hasAnyHours((await business())?.hours) : hasAnyHours(settings.hours)
    }
    case 'google-reviews':
      return Boolean(await resolveStringSetting(event, GOOGLE_PLACES_KEY_SETTING)) && Boolean((await business())?.googlePlaceId)
    case 'availability':
      return (await rowsExist(db.select({ n: count() }).from(availabilityFeeds).where(eq(availabilityFeeds.siteId, siteId))))
        || rowsExist(db.select({ n: count() }).from(availabilityBlocks).where(eq(availabilityBlocks.siteId, siteId)))
  }
}

/**
 * The needs of this site's published pages that aren't met yet, in display order. Only
 * pages that mention one of the blocks are read (a plain text search in SQL first — no
 * quotes in the needle, so content stored as an encoded string is found too).
 */
export async function siteSetupNeeds(event: H3Event, siteId: string): Promise<SetupNeed[]> {
  const db = useDb(event)
  const rows = await db.select({ title: contentItems.title, content: contentItems.content })
    .from(contentItems)
    .where(and(
      eq(contentItems.siteId, siteId),
      eq(contentItems.status, 'published'),
      or(...SETUP_NEED_BLOCK_TYPES.map(t => sql`instr(${contentItems.content}, ${t}) > 0`)),
    ))
    .limit(200)

  const pagesByNeed = new Map<SetupNeedKey, string[]>()
  for (const row of rows) {
    const types = blockTypesIn(row.content)
    for (const need of SETUP_NEEDS) {
      if (!need.blocks.some(b => types.has(b))) continue
      const pages = pagesByNeed.get(need.key) ?? []
      if (!pages.includes(row.title)) pages.push(row.title)
      pagesByNeed.set(need.key, pages)
    }
  }
  if (pagesByNeed.size === 0) return []

  let businessInfo: Promise<BusinessInfo | null> | null = null
  const business = () => (businessInfo ??= getBusinessInfo(event))
  const out: SetupNeed[] = []
  for (const need of SETUP_NEEDS) {
    const pages = pagesByNeed.get(need.key)
    if (!pages || await isMet(event, db, siteId, need.key, business)) continue
    out.push({ key: need.key, title: need.title, help: need.help, to: need.to, pages: pages.slice(0, MAX_PAGES_NAMED) })
  }
  return out
}

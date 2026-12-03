import type { H3Event } from 'h3'
import { and, eq, gt, lt } from 'drizzle-orm'
import { ulid } from 'ulid'
import { availabilityBlocks, emailMessages, sites } from '@nuxflow/db/schema'
import { todayIn } from '@nuxflow/canvas/events'
import { useDb } from './db'
import { findPublishedPage, parseLocalePath } from './public-page'
import { checkContentAccess } from './content-access'
import { systemMailbox } from './system-mailbox'
import { STAYS_MAILBOX_LOCAL_PART, makeSnippet } from './inbound-email'
import { notifySiteRole } from './notify'
import { notFound, validationError } from './response'
import { nightsBetween, parseStayEnquiry, stayProblem } from '@nuxflow/canvas/stays'

// Holiday-let enquiries: a visitor picks nights on an Availability calendar block that has
// enquiries switched on and sends their details. The enquiry lands in Admin → Inbox
// ("Holiday-let enquiries", a lead), where replying emails them, and the team is notified.
// Nothing is booked or held: the owner confirms by replying.

const AVAILABILITY_BLOCK = 'canvas-availability'

interface BlockLike { id?: string; type?: string; props?: Record<string, unknown>; children?: Record<string, unknown> }

/** The Availability calendar block with this id on a page, looking inside columns too. */
export function findAvailabilityBlock(content: unknown, blockId: string): BlockLike | null {
  const walk = (list: unknown): BlockLike | null => {
    if (!Array.isArray(list)) return null
    for (const b of list as BlockLike[]) {
      if (!b || typeof b !== 'object') continue
      if (b.id === blockId && b.type === AVAILABILITY_BLOCK) return b
      for (const kids of Object.values(b.children ?? {})) {
        const found = walk(kids)
        if (found) return found
      }
    }
    return null
  }
  return walk((content as { blocks?: unknown } | null)?.blocks)
}

export interface StayEnquiryInput {
  path: string
  block: string
  arrive: string
  leave: string
  guests: number
  name: string
  email: string
  phone?: string
  message?: string
}

function dayText(date: string, locale: string): string {
  try {
    return new Date(`${date}T00:00:00Z`).toLocaleDateString(locale, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
  }
  catch {
    return date
  }
}

export async function sendStayEnquiry(event: H3Event, siteId: string, input: StayEnquiryInput): Promise<{ sent: true }> {
  const db = useDb(event)
  const slugPath = input.path.replace(/^\/+|\/+$/g, '') || 'home'
  const { locale, slug } = await parseLocalePath(db, siteId, slugPath)
  const page = await findPublishedPage(db, siteId, slug || 'home', locale)
  if (!page) throw notFound()
  const gate = await checkContentAccess(event, { id: page.id, sourceItemId: page.sourceItemId, visibility: page.visibility, settings: page.settings as Record<string, unknown> | null }, siteId)
  if (gate?.blocked) throw notFound()
  const block = findAvailabilityBlock(page.content, input.block)
  const settings = parseStayEnquiry(block?.props)
  if (!block || !settings.enabled) throw notFound('This calendar doesn\'t take enquiries.')
  if (input.guests > settings.maxGuests) throw validationError(`This place sleeps up to ${settings.maxGuests}. Please get in touch about larger groups.`)

  const site = await db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { timezone: true, locale: true } })
  const today = todayIn(site?.timezone || 'UTC')
  // Only the nights asked for need checking: a translation shares its original's calendar.
  const booked = await db.query.availabilityBlocks.findMany({
    where: and(
      eq(availabilityBlocks.siteId, siteId),
      eq(availabilityBlocks.contentItemId, page.sourceItemId ?? page.id),
      lt(availabilityBlocks.startDate, input.leave),
      gt(availabilityBlocks.endDate, input.arrive),
    ),
    columns: { startDate: true, endDate: true },
  })
  const problem = stayProblem(input.arrive, input.leave, today, settings, booked.map(b => ({ start: b.startDate, end: b.endDate })))
  if (problem) throw validationError(problem)

  const dateLocale = page.locale || site?.locale || 'en-GB'
  const nights = nightsBetween(input.arrive, input.leave)
  const stay = `${dayText(input.arrive, dateLocale)} to ${dayText(input.leave, dateLocale)} (${nights} ${nights === 1 ? 'night' : 'nights'})`
  const guests = `${input.guests} ${input.guests === 1 ? 'guest' : 'guests'}`
  const pagePath = slugPath === 'home' ? '/' : `/${slugPath}`
  const details = [
    `Dates: ${stay}`,
    `Guests: ${input.guests}`,
    `Name: ${input.name}`,
    `Email: ${input.email}`,
    input.phone ? `Phone: ${input.phone}` : null,
    `Page: ${page.title} (${pagePath})`,
  ].filter(Boolean).join('\n')
  const text = [input.message ? `${input.message}\n` : null, details].filter(Boolean).join('\n')
  const subject = `Stay enquiry: ${stay}, ${guests}`

  const mailbox = await systemMailbox(event, db, siteId, STAYS_MAILBOX_LOCAL_PART, 'Holiday-let enquiries')
  const id = ulid()
  await db.insert(emailMessages).values({
    id,
    siteId,
    mailboxId: mailbox.id,
    threadId: id,
    direction: 'inbound',
    fromAddress: input.email,
    fromName: input.name,
    toAddress: mailbox.address,
    subject,
    snippet: makeSnippet(input.message || details),
    textBody: text,
    category: 'lead',
    aiSummary: `${stay}, ${guests}`,
    size: text.length,
  })

  await notifySiteRole(event, {
    siteId,
    minRole: 'editor',
    type: 'availability.enquiry',
    title: `Stay enquiry from ${input.name}`,
    body: `${input.name} <${input.email}> asked about ${stay} for ${guests} (${page.title}).`,
    data: { emailMessageId: id, threadId: id },
    sendEmailNotification: true,
    sendPush: true,
    pushUrl: `/admin/inbox?message=${id}`,
    actionLabel: 'Open in inbox',
  }).catch(err => console.error('[stay-enquiry] Notification failed:', err))

  return { sent: true }
}

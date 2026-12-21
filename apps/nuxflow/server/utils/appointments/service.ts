import type { H3Event } from 'h3'
import { eq } from 'drizzle-orm'
import { sites } from '@nuxflow/db/schema'
import { useDb } from '../db'
import { findPublishedPage, parseLocalePath } from '../public-page'
import { checkContentAccess } from '../content-access'
import { requireSiteId } from '../site-context'
import { notFound } from '../response'
import { parseService, type AppointmentService } from '../../../shared/lib/appointments'
import { findBlock, type StoredBlock } from '@nuxflow/canvas/tree'
import { APPOINTMENT_BLOCK } from './shared'

// ── The service on a page ───────────────────────────────────────────────────

/** An Appointment block by id, anywhere in a page's blocks (columns included). */
export function findAppointmentBlock(content: unknown, blockId: string): StoredBlock | null {
  return findBlock(content, blockId, APPOINTMENT_BLOCK)
}

export interface ServiceContext {
  siteId: string
  page: { id: string; slug: string; title: string; sourceItemId: string | null }
  blockId: string
  service: AppointmentService
  timeZone: string
  locale: string
}

/**
 * The service an Appointment block offers on the published page at `path`, when the visitor
 * may see that page. 404 otherwise, so a gated page isn't confirmed.
 */
export async function resolveService(event: H3Event, path: string, blockId: string): Promise<ServiceContext> {
  const siteId = requireSiteId(event)
  const db = useDb(event)
  const slugPath = path.replace(/^\/+|\/+$/g, '') || 'home'
  const { locale, slug } = await parseLocalePath(db, siteId, slugPath)
  const page = await findPublishedPage(db, siteId, slug || 'home', locale)
  if (!page) throw notFound()
  const gate = await checkContentAccess(event, { id: page.id, sourceItemId: page.sourceItemId, visibility: page.visibility, settings: page.settings as Record<string, unknown> | null }, siteId)
  if (gate?.blocked) throw notFound()
  const block = findAppointmentBlock(page.content, blockId)
  if (!block) throw notFound()
  const site = await db.query.sites.findFirst({ where: eq(sites.id, siteId), columns: { timezone: true, locale: true } })
  return {
    siteId,
    page: { id: page.id, slug: page.slug, title: page.title, sourceItemId: page.sourceItemId },
    blockId,
    service: parseService(block.props, page.title),
    timeZone: site?.timezone || 'UTC',
    locale: page.locale || site?.locale || 'en',
  }
}

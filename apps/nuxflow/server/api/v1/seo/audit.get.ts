import { defineEventHandler } from 'h3'
import { contentItems, contentTypes, media, menus, redirects, taxonomies, taxonomyTerms } from '@nuxflow/db/schema'
import { and, desc, eq, gt, inArray } from 'drizzle-orm'
import { useDb } from '../../../utils/db'
import { requireRole } from '../../../utils/permissions'
import { getSeoSettings, publicPathForItem, robotsSaysNoindex } from '../../../utils/seo'
import {
  analyzeContentForAudit,
  buildSeoAudit,
  isBuiltinPublicPath,
  LARGE_IMAGE_BYTES,
  normalizeInternalLinkPath,
  type AuditItemInput,
  type BrokenMenuLink,
} from '../../../utils/seo-audit'
import { requireSiteId } from '../../../utils/site-context'
import { getSiteInfo } from '../../../utils/site-info'
import { registerOutboundLinks } from '../../../utils/outbound-links'

// Newest published items checked per run — enough for any realistic editorial backlog
// while keeping one request's D1 read bounded.
const AUDIT_ITEM_CAP = 2000

/**
 * Admin → SEO → Audit: per-page problems (missing/too-long/duplicate titles and
 * descriptions, no share image, noindexed, broken internal links) plus site-level
 * configuration and navigation menu link checks.
 */
export default defineEventHandler(async (event) => {
  await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)

  const [seo, site, types, rows, siteMenus, siteRedirects, siteTaxonomies, largeMedia] = await Promise.all([
    getSeoSettings(db, siteId),
    getSiteInfo(event, siteId),
    db.query.contentTypes.findMany({ where: eq(contentTypes.siteId, siteId), columns: { id: true, slug: true, singularName: true } }),
    db.query.contentItems.findMany({
      where: and(eq(contentItems.siteId, siteId), eq(contentItems.status, 'published')),
      columns: {
        id: true, title: true, slug: true, locale: true, sourceItemId: true, typeId: true, visibility: true,
        content: true, seoTitle: true, seoDescription: true, excerpt: true, ogImage: true, metaRobots: true, canonicalUrl: true, focusKeyword: true,
      },
      orderBy: [desc(contentItems.publishedAt)],
      limit: AUDIT_ITEM_CAP,
    }),
    db.query.menus.findMany({ where: eq(menus.siteId, siteId), columns: { name: true, items: true, location: true } }),
    db.query.redirects.findMany({ where: eq(redirects.siteId, siteId), columns: { from: true, statusCode: true } }),
    db.query.taxonomies.findMany({ where: eq(taxonomies.siteId, siteId), columns: { id: true, slug: true } }),
    db.query.media.findMany({
      where: and(eq(media.siteId, siteId), gt(media.size, LARGE_IMAGE_BYTES)),
      columns: { url: true, size: true, mimeType: true },
    }),
  ])
  const largeImageSizes = new Map<string, number>()
  for (const m of largeMedia) {
    if (m.mimeType.startsWith('image/')) largeImageSizes.set(m.url, m.size)
  }
  const siteTerms = siteTaxonomies.length
    ? await db.query.taxonomyTerms.findMany({
        where: inArray(taxonomyTerms.taxonomyId, siteTaxonomies.map(t => t.id)),
        columns: { taxonomyId: true, slug: true },
      })
    : []
  const typeById = new Map(types.map(t => [t.id, t]))
  const slugById = new Map(rows.map(r => [r.id, r.slug]))
  const taxSlugById = new Map(siteTaxonomies.map(t => [t.id, t.slug]))
  const defaultLocale = site?.locale || 'en'

  const validPaths = new Set<string>(['/'])
  for (const t of siteTaxonomies) validPaths.add(`/${t.slug.toLowerCase()}`)
  for (const term of siteTerms) {
    const taxSlug = taxSlugById.get(term.taxonomyId)
    if (taxSlug) validPaths.add(`/${taxSlug.toLowerCase()}/${term.slug.toLowerCase()}`)
  }
  for (const redir of siteRedirects) {
    if (redir.statusCode !== 410) {
      const p = normalizeInternalLinkPath(redir.from)
      if (p) validPaths.add(p)
    }
  }

  const items: AuditItemInput[] = rows.map((r) => {
    const type = r.typeId ? typeById.get(r.typeId) : undefined
    const path = publicPathForItem({ slug: r.slug, locale: r.locale, sourceSlug: r.sourceItemId ? slugById.get(r.sourceItemId) ?? null : null }, defaultLocale)
    validPaths.add(path.toLowerCase())
    const signals = analyzeContentForAudit(r.content)
    return {
      id: r.id,
      title: r.title,
      path,
      slug: r.slug,
      typeSlug: type?.slug ?? null,
      typeName: type?.singularName ?? null,
      isPublic: r.visibility === 'public',
      seoTitle: r.seoTitle,
      description: r.seoDescription || r.excerpt,
      hasOwnDescription: Boolean(r.seoDescription),
      ogImage: r.ogImage,
      noindex: robotsSaysNoindex(r.metaRobots) || Boolean(type && !r.metaRobots && seo.noindexContentTypes.includes(type.slug)),
      canonicalUrl: r.canonicalUrl,
      focusKeyword: r.focusKeyword,
      internalLinks: signals.internalLinks,
      externalLinks: r.visibility === 'public' ? signals.externalLinks : [],
      imageUrls: signals.imageUrls,
      missingAltImages: signals.missingAltImages,
      h1Count: signals.h1Count,
      isCanvas: signals.isCanvas,
      wordCount: signals.wordCount,
      bodyText: signals.bodyText,
    }
  })

  // Only flag broken/orphan links when we saw the whole site (not truncated at AUDIT_ITEM_CAP).
  const checkLinks = rows.length < AUDIT_ITEM_CAP
  const brokenMenuLinks: BrokenMenuLink[] = []
  const menuLinkedPaths = new Set<string>()
  if (checkLinks) {
    type MenuNode = { label?: string; url?: string; children?: unknown }
    // Every level, not just the top: a submenu link is as visible as a top-level one.
    const flatten = (nodes: unknown): MenuNode[] => (Array.isArray(nodes) ? nodes as MenuNode[] : [])
      .flatMap(n => (n && typeof n === 'object' ? [n, ...flatten(n.children)] : []))
    // Only menus shown on the site (with a header/footer/sidebar location): the "(Backup — …)"
    // copies a starter switch leaves have none, and visitors never see them (QA BUG-043).
    for (const menu of siteMenus.filter(m => m.location)) {
      for (const item of flatten(menu.items)) {
        if (!item?.url) continue
        const norm = normalizeInternalLinkPath(item.url)
        if (!norm) continue
        menuLinkedPaths.add(norm)
        if (!isBuiltinPublicPath(norm) && !validPaths.has(norm)) {
          brokenMenuLinks.push({ menuName: menu.name, label: item.label || item.url, url: item.url })
        }
      }
    }
  }

  // Links to other websites: recorded for the hourly background check, with what it found so far.
  const ownHosts = [event.context.siteDomain ?? '', site?.domain ?? '']
  if (seo.canonicalUrl && URL.canParse(seo.canonicalUrl)) ownHosts.push(new URL(seo.canonicalUrl).hostname)
  const outboundLinks = await registerOutboundLinks(db, siteId, items.flatMap(i => i.externalLinks ?? []), { complete: checkLinks, ownHosts })

  return buildSeoAudit(items, seo, {
    outboundLinks,
    truncated: !checkLinks,
    siteDomain: event.context.siteDomain ?? '',
    largeImageSizes,
    ...(checkLinks ? { validPaths, brokenMenuLinks, menuLinkedPaths } : {}),
  })
})

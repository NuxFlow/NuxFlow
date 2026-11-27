import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { and, desc, eq, or, sql } from 'drizzle-orm'
import {
  contentItems,
  contentTypes,
  forms,
  media,
  menus,
  sites,
  taxonomies,
  taxonomyTerms,
  userSiteRoles,
  users,
} from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'
import { isSuperAdminOnSite, requireAuth, roleAtLeast } from '../../../utils/permissions'
import { requireSiteId } from '../../../utils/site-context'
import { rateLimit } from '../../../utils/rate-limit'
import { parseQuery } from '../../../utils/validate'
import type { AdminSearchItem, AdminSearchResponse } from '../../../../shared/lib/admin-search-types'

const querySchema = z.object({
  q: z.string().max(100).optional(),
})

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, ch => `\\${ch}`)
}

/**
 * Admin global search / command palette endpoint.
 * Searches across content, media, forms, taxonomy terms, menus, users and (for super admins)
 * sites — strictly scoped to the current site and gated by the caller's role.
 */
export default defineEventHandler(async (event): Promise<AdminSearchResponse> => {
  const { userId, role } = await requireAuth(event)
  await rateLimit(event, { limit: 120, windowMs: 60_000, keyPrefix: 'admin-search' })
  const siteId = requireSiteId(event)
  const parsed = parseQuery(event, querySchema)
  const q = parsed.q?.trim() ?? ''

  if (q.length < 2) {
    return { query: q, items: [] }
  }

  const db = useDb(event)
  const pattern = `%${escapeLike(q)}%`
  const canEditor = roleAtLeast(role, 'editor')
  const canAdmin = roleAtLeast(role, 'admin')
  const isSuper = await isSuperAdminOnSite(db, userId, siteId)

  const [
    contentRows,
    mediaRows,
    formRows,
    termRows,
    menuRows,
    userRows,
    siteRows,
  ] = await Promise.all([
    // Content items (all team roles)
    db.select({
      id: contentItems.id,
      title: contentItems.title,
      slug: contentItems.slug,
      status: contentItems.status,
      typeName: contentTypes.singularName,
      typeSlug: contentTypes.slug,
    })
      .from(contentItems)
      .innerJoin(contentTypes, eq(contentTypes.id, contentItems.typeId))
      .where(and(
        eq(contentItems.siteId, siteId),
        or(
          sql`${contentItems.title} LIKE ${pattern} ESCAPE '\\'`,
          sql`${contentItems.slug} LIKE ${pattern} ESCAPE '\\'`,
        ),
      ))
      .orderBy(desc(contentItems.updatedAt))
      .limit(8),

    // Media (all team roles)
    db.select({
      id: media.id,
      originalName: media.originalName,
      filename: media.filename,
      mimeType: media.mimeType,
      altText: media.altText,
    })
      .from(media)
      .where(and(
        eq(media.siteId, siteId),
        or(
          sql`${media.originalName} LIKE ${pattern} ESCAPE '\\'`,
          sql`${media.filename} LIKE ${pattern} ESCAPE '\\'`,
          sql`${media.altText} LIKE ${pattern} ESCAPE '\\'`,
        ),
      ))
      .orderBy(desc(media.createdAt))
      .limit(5),

    // Forms (editor+)
    canEditor
      ? db.select({
          id: forms.id,
          name: forms.name,
          slug: forms.slug,
          status: forms.status,
        })
          .from(forms)
          .where(and(
            eq(forms.siteId, siteId),
            or(
              sql`${forms.name} LIKE ${pattern} ESCAPE '\\'`,
              sql`${forms.slug} LIKE ${pattern} ESCAPE '\\'`,
            ),
          ))
          .orderBy(desc(forms.updatedAt))
          .limit(5)
      : Promise.resolve([]),

    // Taxonomy terms (editor+)
    canEditor
      ? db.select({
          id: taxonomyTerms.id,
          name: taxonomyTerms.name,
          slug: taxonomyTerms.slug,
          taxonomyName: taxonomies.name,
        })
          .from(taxonomyTerms)
          .innerJoin(taxonomies, eq(taxonomies.id, taxonomyTerms.taxonomyId))
          .where(and(
            eq(taxonomies.siteId, siteId),
            or(
              sql`${taxonomyTerms.name} LIKE ${pattern} ESCAPE '\\'`,
              sql`${taxonomyTerms.slug} LIKE ${pattern} ESCAPE '\\'`,
            ),
          ))
          .limit(5)
      : Promise.resolve([]),

    // Menus (editor+)
    canEditor
      ? db.select({
          id: menus.id,
          name: menus.name,
          location: menus.location,
        })
          .from(menus)
          .where(and(
            eq(menus.siteId, siteId),
            or(
              sql`${menus.name} LIKE ${pattern} ESCAPE '\\'`,
              sql`${menus.location} LIKE ${pattern} ESCAPE '\\'`,
            ),
          ))
          .orderBy(desc(menus.updatedAt))
          .limit(5)
      : Promise.resolve([]),

    // Users on this site (admin+)
    canAdmin
      ? db.select({
          id: users.id,
          name: users.name,
          email: users.email,
          role: userSiteRoles.role,
        })
          .from(userSiteRoles)
          .innerJoin(users, eq(users.id, userSiteRoles.userId))
          .where(and(
            eq(userSiteRoles.siteId, siteId),
            or(
              sql`${users.name} LIKE ${pattern} ESCAPE '\\'`,
              sql`${users.email} LIKE ${pattern} ESCAPE '\\'`,
            ),
          ))
          .limit(5)
      : Promise.resolve([]),

    // Sites (super admin)
    isSuper
      ? db.select({
          id: sites.id,
          name: sites.name,
          domain: sites.domain,
          status: sites.status,
        })
          .from(sites)
          .where(or(
            sql`${sites.name} LIKE ${pattern} ESCAPE '\\'`,
            sql`${sites.domain} LIKE ${pattern} ESCAPE '\\'`,
          ))
          .limit(5)
      : Promise.resolve([]),
  ])

  const items: AdminSearchItem[] = [
    ...contentRows.map(c => ({
      id: `content:${c.id}`,
      group: 'content' as const,
      title: c.title,
      subtitle: `${c.typeName} · /${c.slug}`,
      badge: c.status,
      to: `/admin/content/${c.id}`,
      icon: c.typeSlug === 'post' ? 'i-lucide-newspaper' : c.typeSlug === 'event' ? 'i-lucide-calendar-check' : 'i-lucide-file-text',
    })),
    ...mediaRows.map(m => ({
      id: `media:${m.id}`,
      group: 'media' as const,
      title: m.originalName || m.filename,
      subtitle: m.altText ? `${m.mimeType} · ${m.altText}` : m.mimeType,
      to: '/admin/media',
      icon: m.mimeType.startsWith('image/') ? 'i-lucide-image' : m.mimeType.startsWith('video/') ? 'i-lucide-video' : 'i-lucide-file',
    })),
    ...formRows.map(f => ({
      id: `form:${f.id}`,
      group: 'forms' as const,
      title: f.name,
      subtitle: f.slug,
      badge: f.status,
      to: `/admin/forms/${f.id}/edit`,
      icon: 'i-lucide-list-checks',
    })),
    ...termRows.map(t => ({
      id: `term:${t.id}`,
      group: 'taxonomies' as const,
      title: t.name,
      subtitle: `${t.taxonomyName} · ${t.slug}`,
      to: '/admin/taxonomies',
      icon: 'i-lucide-tag',
    })),
    ...menuRows.map(m => ({
      id: `menu:${m.id}`,
      group: 'menus' as const,
      title: m.name,
      subtitle: m.location ? `Location: ${m.location}` : null,
      to: `/admin/menus/${m.id}`,
      icon: 'i-lucide-navigation',
    })),
    ...userRows.map(u => ({
      id: `user:${u.id}`,
      group: 'users' as const,
      title: u.name || u.email,
      subtitle: u.email,
      badge: u.role,
      to: '/admin/users',
      icon: 'i-lucide-user',
    })),
    ...siteRows.map(s => ({
      id: `site:${s.id}`,
      group: 'sites' as const,
      title: s.name,
      subtitle: s.domain,
      badge: s.status,
      to: '/admin/super/sites',
      icon: 'i-lucide-globe',
    })),
  ]

  return { query: q, items }
})

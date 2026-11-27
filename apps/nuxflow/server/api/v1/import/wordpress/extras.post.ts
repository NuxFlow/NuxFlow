import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { ulid } from 'ulid'
import { eq } from 'drizzle-orm'
import { menus, redirects } from '@nuxflow/db/schema'
import { requireRole } from '../../../../utils/permissions'
import { useDb } from '../../../../utils/db'
import { writeAuditLog } from '../../../../utils/audit'
import { clearRedirectCache } from '../../../../utils/redirect-cache'
import { requireSiteId } from '../../../../utils/site-context'

const menuNodeSchema: z.ZodType<{
  id: string
  label: string
  url: string
  target?: '_blank'
  children: unknown[]
}> = z.lazy(() => z.object({
  id: z.string().min(1).max(100),
  label: z.string().min(1).max(120),
  url: z.string().min(1).max(500),
  target: z.enum(['_blank']).optional(),
  children: z.array(menuNodeSchema).max(50).default([]),
}))

const bodySchema = z.object({
  importId: z.string().min(1).max(64),
  redirects: z.array(z.object({
    from: z.string().min(2).max(500),
    to: z.string().min(1).max(500),
  })).max(200).optional(),
  menus: z.array(z.object({
    name: z.string().min(1).max(120),
    items: z.array(menuNodeSchema).max(100),
  })).max(20).optional(),
})

/**
 * WordPress import extras step: creates 301 redirects (from old `/YYYY/MM/DD/slug` and
 * `/?p=123` URLs) and navigation menus. Idempotent: existing redirects (by `from`) and
 * existing menus (by `name`) are skipped.
 */
export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const db = useDb(event)
  const body = await parseBody(event, bodySchema)

  let redirectsCreated = 0
  let menusCreated = 0

  if (body.redirects?.length) {
    const existing = new Set((await db.select({ from: redirects.from })
      .from(redirects)
      .where(eq(redirects.siteId, siteId))).map(r => r.from.toLowerCase()))

    const toInsert = []
    for (const r of body.redirects) {
      const from = r.from.trim().toLowerCase()
      const to = r.to.trim()
      if (!from.startsWith('/') || !to.startsWith('/') || existing.has(from)) continue
      existing.add(from)
      toInsert.push({ id: ulid(), siteId, from, to, statusCode: 301 })
    }
    if (toInsert.length > 0) {
      for (let i = 0; i < toInsert.length; i += 10) {
        await db.insert(redirects).values(toInsert.slice(i, i + 10))
      }
      redirectsCreated = toInsert.length
      clearRedirectCache(siteId)
    }
  }

  if (body.menus?.length) {
    const existingNames = new Set((await db.select({ name: menus.name })
      .from(menus)
      .where(eq(menus.siteId, siteId))).map(m => m.name.toLowerCase()))

    for (const m of body.menus) {
      if (existingNames.has(m.name.toLowerCase())) continue
      existingNames.add(m.name.toLowerCase())
      await db.insert(menus).values({
        id: ulid(),
        siteId,
        name: m.name,
        items: m.items,
      })
      menusCreated++
    }
  }

  if (redirectsCreated > 0 || menusCreated > 0) {
    await writeAuditLog(event, userId, {
      action: 'create',
      resource: 'wordpress_import',
      resourceId: body.importId,
      after: { redirectsCreated, menusCreated },
    })
  }

  return { redirectsCreated, menusCreated }
})

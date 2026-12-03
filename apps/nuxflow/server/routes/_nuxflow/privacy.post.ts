import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { contentItems, contentRevisions, contentTypes } from '@nuxflow/db/schema'
import { isForeignOriginRequest } from '../../utils/csrf'
import { useDb } from '../../utils/db'
import { requireRole } from '../../utils/permissions'
import { requireSiteId } from '../../utils/site-context'
import { assertWithinPlan } from '../../utils/hosting-plans'
import { eraseSubjectByEmail } from '../../utils/gdpr-dsar'
import { generateSitePrivacyPolicy } from '../../utils/gdpr-policy'
import { writeAuditLog } from '../../utils/audit'
import { waitUntil } from '../../utils/cf-env'
import { purgeAllPublicPages } from '../../utils/edge-cache'
import { reindexContentItems } from '../../utils/search'
import { conflict, forbidden, notFound } from '../../utils/response'

const bodySchema = z.discriminatedUnion('action', [
  z.object({
    action: z.literal('dsar-erase'),
    email: z.string().trim().min(1).max(254),
    anonymizeOrders: z.boolean().default(false),
  }),
  z.object({
    action: z.literal('generate-policy'),
    mode: z.enum(['create', 'overwrite']).default('create'),
  }),
])

export default defineEventHandler(async (event) => {
  if (isForeignOriginRequest(event)) throw forbidden('Only from this site')
  const { userId } = await requireRole(event, 'admin')
  const siteId = requireSiteId(event)
  const body = await parseBody(event, bodySchema)

  if (body.action === 'dsar-erase') {
    return eraseSubjectByEmail(event, siteId, body.email, {
      anonymizeOrders: body.anonymizeOrders,
      actorUserId: userId,
    })
  }

  const db = useDb(event)
  const pageType = await db.query.contentTypes.findFirst({
    where: and(eq(contentTypes.siteId, siteId), eq(contentTypes.slug, 'page')),
    columns: { id: true },
  })
  if (!pageType) throw notFound('Page content type not found')

  const existing = await db.query.contentItems.findFirst({
    where: and(eq(contentItems.siteId, siteId), eq(contentItems.slug, 'privacy')),
  })
  if (existing && body.mode !== 'overwrite') {
    throw conflict('A /privacy page already exists. Confirm overwrite to replace its content.')
  }

  const content = await generateSitePrivacyPolicy(event, siteId)
  const now = new Date().toISOString()

  if (existing) {
    await db.insert(contentRevisions).values({
      id: ulid(),
      itemId: existing.id,
      authorId: userId,
      content: existing.content,
      title: existing.title,
      summary: 'Before GDPR policy generator overwrite',
      kind: 'milestone',
    })
    await db.update(contentItems).set({
      content,
      updatedAt: now,
      version: existing.version + 1,
    }).where(and(eq(contentItems.id, existing.id), eq(contentItems.siteId, siteId)))

    // Content changes don't run the search_index trigger — index the new text.
    await reindexContentItems(db, siteId, [existing.id])
    await writeAuditLog(event, userId, { action: 'update', resource: 'content_item', resourceId: existing.id, after: { generatedPrivacyPolicy: true } })
    waitUntil(event, purgeAllPublicPages(event, siteId).catch(() => {}))
    return { id: existing.id, slug: 'privacy', updated: true }
  }

  await assertWithinPlan(event, 'content')
  const id = ulid()
  await db.insert(contentItems).values({
    id,
    siteId,
    typeId: pageType.id,
    authorId: userId,
    slug: 'privacy',
    title: 'Privacy Policy',
    status: 'published',
    visibility: 'public',
    content,
    publishedAt: now,
  })
  await reindexContentItems(db, siteId, [id])
  await writeAuditLog(event, userId, { action: 'create', resource: 'content_item', resourceId: id, after: { generatedPrivacyPolicy: true } })
  waitUntil(event, purgeAllPublicPages(event, siteId).catch(() => {}))
  return { id, slug: 'privacy', updated: false }
})

import { defineEventHandler, getRouterParam } from 'h3'
import { purgeCommentedPage } from '../../../../utils/comment-cache'
import { requireSiteId } from '../../../../utils/site-context'
import { z } from 'zod'
import { useDb } from '../../../../utils/db'
import { ulid } from 'ulid'
import { rateLimit } from '../../../../utils/rate-limit'
import { created } from '../../../../utils/response'
import { getContentItemOrThrow } from '../../../../utils/content-queries'
import { getCommentByIdOrThrow } from '../../../../utils/resource-queries'
import { buildAuditLogInsert, batchWithAudit } from '../../../../utils/audit'
import { getUserSiteRole, roleAtLeast, type Role } from '../../../../utils/permissions'
import { hasStrongAuth, isStaff2faRequired } from '../../../../utils/two-factor-policy'
import { checkContentAccess } from '../../../../utils/content-access'
import { waitUntil } from '../../../../utils/cf-env'
import { moderateText } from '../../../../utils/moderation'
import { dispatchPluginHook } from '../../../../utils/plugin-hooks'
import { notifySiteRole } from '../../../../utils/notify'
import { getCommentSettings, isCommentsAutoClosed } from '../../../../utils/comment-settings'
import { comments, contentTypes } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'

const bodySchema = z.object({
  guestName: z.string().min(1).max(100).optional(),
  guestEmail: z.email().optional(),
  body: z.string().min(1).max(5000),
  parentId: z.string().optional(),
})

export default defineEventHandler(async (event) => {
  await rateLimit(event, { limit: 10, windowMs: 60_000, keyPrefix: 'comments' })

  const siteId = requireSiteId(event)
  const itemId = getRouterParam(event, 'id')!
  const parsed = await parseBody(event, bodySchema)

  const session = await getAuthSession(event).catch(() => null)

  // Guests must supply a name and email; logged-in users do not need to
  if (!session && (!parsed.guestName || !parsed.guestEmail)) {
    throw validationError('guestName and guestEmail are required for unauthenticated comments')
  }

  const db = useDb(event)

  // The three checks below are all independent D1 lookups — none reads a value another
  // produces — so they run concurrently rather than as three serialized round trips.
  // - The item must belong to this site — otherwise a caller could attach a comment to
  //   another tenant's content item by supplying its (unguessable but not secret) ULID.
  // - parentId has no DB-level FK (comments.parentId is deliberately a plain column —
  //   see CLAUDE.md/schema comment on why a self-referencing FK here risks silent data
  //   loss on a future migration), so nothing else verifies a caller-supplied parentId
  //   is actually an existing comment on THIS item/site. Without this, a caller could
  //   reply-thread onto an arbitrary/nonexistent id, or onto another tenant's comment by
  //   guessing its ULID, and have it silently accepted.
  // - Auto-approval needs a staff role (author+) on THIS site, not merely "has a valid
  //   session somewhere." Accounts/sessions are global across this multi-tenant install,
  //   and anyone can become a `member` where public registration is open — so neither a
  //   bare session nor just any role here is a reason to skip moderation. Reuses the
  //   `session` already fetched above instead of a second Better Auth lookup.
  const [item, , roleRow, commentSettings] = await Promise.all([
    getContentItemOrThrow(db, siteId, itemId, 'Content item not found', { id: true, status: true, allowComments: true, typeId: true, visibility: true, settings: true, sourceItemId: true, publishedAt: true }),
    parsed.parentId
      ? getCommentByIdOrThrow(db, siteId, parsed.parentId, 'Parent comment not found', itemId)
      : Promise.resolve(null),
    session ? getUserSiteRole(db, session.user.id, siteId) : Promise.resolve(undefined),
    getCommentSettings(db, siteId),
  ])

  if (!commentSettings.enabled) {
    throw forbidden('Comments are disabled on this site')
  }

  // Comments are a public-page feature: only published items with comments turned on
  // accept them. Without this, anyone holding an item's id could attach comments to a
  // draft or to a page whose comments are switched off — filling the moderation queue
  // with content no visitor could ever have posted through the site.
  // Per-item override takes precedence; null means "inherit from content type" (same
  // rule as api/public/pages/[...slug].get.ts).
  const commentsEnabled = item.allowComments ?? (await db.query.contentTypes.findFirst({
    where: and(eq(contentTypes.id, item.typeId), eq(contentTypes.siteId, siteId)),
    columns: { hasComments: true },
  }))?.hasComments ?? false
  if (item.status !== 'published' || !commentsEnabled) {
    throw forbidden('Comments are not open on this item')
  }
  if (isCommentsAutoClosed(item.publishedAt, commentSettings.autoCloseDays)) {
    throw forbidden('Comments are closed on this item')
  }
  // Only people who can read the page may join its discussion — same members/tier gate as
  // the page itself (and the comments list, content/[id]/comments.get.ts).
  const staffRole = roleRow && roleAtLeast(roleRow.role as Role, 'author') ? (roleRow.role as Role) : null
  const isStaff = Boolean(
    staffRole
    && (!(await isStaff2faRequired(event, staffRole)) || (session?.user?.id && await hasStrongAuth(db, session.user.id))),
  )
  if (item.visibility === 'private' || (!isStaff && await checkContentAccess(event, { id: item.id, sourceItemId: item.sourceItemId, visibility: item.visibility, settings: item.settings as Record<string, unknown> | null }, siteId))) {
    throw forbidden('Comments are not open on this item')
  }

  const status = isStaff ? 'approved' : 'pending'

  const id = ulid()

  const commentInsert = db.insert(comments).values({
    id,
    siteId,
    itemId,
    authorId: session?.user?.id ?? null,
    parentId: parsed.parentId ?? null,
    guestName: session ? null : (parsed.guestName ?? null),
    guestEmail: session ? null : (parsed.guestEmail ?? null),
    body: parsed.body,
    status,
  })

  // Guest comments have no userId to attribute the action to, so only
  // authenticated submissions get an audit entry — matching the moderation
  // routes' actor-based pattern.
  const auditInsert = session?.user?.id
    ? buildAuditLogInsert(event, session.user.id, {
        action: 'create',
        resource: 'comment',
        resourceId: id,
        after: { itemId, status },
      })
    : null

  await batchWithAudit(db, [commentInsert], auditInsert)
  // A comment approved straight away shows on the cached page at once.
  await purgeCommentedPage(event, db, siteId, itemId, status === 'approved')

  waitUntil(event, (async () => {
    // Only bother AI-checking comments that already need human review — an approved staff
    // comment skips this entirely (trusted account, no reason to spend a model call on it).
    if (status === 'pending') {
      const result = await moderateText(event, parsed.body)
      if (result?.flagged) {
        await db.update(comments).set({ status: 'spam' }).where(and(eq(comments.id, id), eq(comments.siteId, siteId)))
        return
      }
    }
    // The team hears about comments waiting for their approval (not spam, not their own).
    if (status === 'pending') {
      const who = session?.user?.name ?? parsed.guestName ?? 'A visitor'
      await notifySiteRole(event, {
        siteId,
        minRole: 'editor',
        type: 'comment.pending',
        title: `New comment from ${who}`,
        body: parsed.body.length > 160 ? `${parsed.body.slice(0, 157)}…` : parsed.body,
        pushUrl: '/admin/comments',
        actionLabel: 'Review comments',
      })
    }
    // Plugins (`hook:comment.created`) hear about non-spam comments on public pages only —
    // a members-only page's discussion is as gated as the page.
    if (item.visibility === 'public') {
      await dispatchPluginHook(event, siteId, 'comment.created', {
        commentId: id,
        itemId,
        parentId: parsed.parentId ?? null,
        status,
        body: parsed.body,
        authorName: session?.user?.name ?? parsed.guestName ?? null,
        isGuest: !session,
      })
    }
  })().catch(err => console.error('[comments] Post-comment processing failed:', err)))

  return created(event, { id, status })
})

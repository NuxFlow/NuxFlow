import { getHeader } from 'h3'
import type { H3Event } from 'h3'
import { ulid } from 'ulid'
import { eq } from 'drizzle-orm'
import { auditLogs, users } from '@nuxflow/db/schema'
import { useDb } from './db'
import { getClientIp } from './client-ip'
import { notifySiteRole } from './notify'
import { dispatchPluginHook } from './plugin-hooks'
import { waitUntil } from './cf-env'

export type MemberJoinedHow = 'registration' | 'social' | 'join'

/**
 * Someone became a member of a site on their own (registered, signed up with Google or
 * GitHub, or pressed "Join" on the accounts site): an audit row on that site, and an in-app
 * notice to its admins (`members.joined`; email and push are off unless an admin turns
 * them on). The audit row is inserted for the given site directly, because on the accounts
 * origin the request has no site of its own. Runs in the background and never throws.
 */
export function recordMemberJoined(event: H3Event, siteId: string, userId: string, how: MemberJoinedHow): void {
  waitUntil(event, (async () => {
    const db = useDb(event)
    const user = await db.query.users.findFirst({ where: eq(users.id, userId), columns: { name: true, email: true } })
    await db.insert(auditLogs).values({
      id: ulid(),
      siteId,
      userId,
      action: 'create',
      resource: 'member',
      resourceId: userId,
      after: { how },
      ipAddress: getClientIp(event) ?? null,
      userAgent: getHeader(event, 'user-agent') ?? null,
    })
    const who = user?.name || user?.email || 'Someone'
    await notifySiteRole(event, {
      siteId,
      minRole: 'admin',
      type: 'members.joined',
      title: `New member: ${who}`,
      body: `${who}${user?.email && user.name ? ` (${user.email})` : ''} joined the site as a member.`,
      pushUrl: '/admin/users',
      actionLabel: 'See members',
    })
    await dispatchPluginHook(event, siteId, 'member.registered', {
      userId,
      name: user?.name ?? null,
      email: user?.email ?? null,
      how,
    })
  })().catch(err => console.error('[members] Recording a new member failed:', err)))
}

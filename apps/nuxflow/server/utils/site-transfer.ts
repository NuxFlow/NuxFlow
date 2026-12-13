import type { H3Event } from 'h3'
import { and, eq, ne } from 'drizzle-orm'
import { ulid } from 'ulid'
import { hostingSubscriptions, userSiteRoles, users } from '@nuxflow/db/schema'
import { useDb } from './db'
import { findSite } from './pool-sites'
import { callPool, poolAdminStub } from './pools'
import { POOL_PROTOCOL } from './pool-admin'
import { eventForSite, getPrimarySite } from './site-info'
import { sendTemplatedEmail } from './email-template'
import { writeAuditLog } from './audit'
import { badRequest, httpError, notFound } from './response'
import { isUnclaimedAccount } from './user-provisioning'

export interface TransferOwnershipInput {
  siteId: string
  newOwnerEmail: string
  actorUserId: string
  removePreviousOwner?: boolean
  /**
   * Say why an address can't take the site (no account, suspended, unconfirmed). Only for
   * the operator: a customer gets one neutral answer, or the form would tell them whether
   * any email has an account here (QA GAP-021).
   */
  explainRefusal?: boolean
}

const NEUTRAL_REFUSAL = 'That address can\'t take over this site yet. The new owner needs an account with that email address, with the address confirmed — ask them to sign up (or confirm their email from their Account page), then try again.'

export async function transferSiteOwnership(event: H3Event, input: TransferOwnershipInput) {
  const db = useDb(event)
  const primary = await getPrimarySite(event)
  if (!primary) throw notFound('Primary site not found')
  const primaryEvent = eventForSite(event, primary.id)

  const email = input.newOwnerEmail.trim().toLowerCase()
  const [newOwner] = await db.select({
    id: users.id,
    name: users.name,
    email: users.email,
    emailVerified: users.emailVerified,
    image: users.image,
    banned: users.banned,
  })
    .from(users)
    .where(eq(users.email, email))
    .limit(1)

  function refuse(status: number, message: string, code?: string): never {
    if (!input.explainRefusal) throw httpError({ status: 409, message: NEUTRAL_REFUSAL, data: { code: 'owner_not_ready' } })
    throw httpError({ status, message, ...(code ? { data: { code } } : {}) })
  }
  if (!newOwner) refuse(404, 'No user account found with that email address. They must create an account first.')
  if (newOwner.banned) refuse(400, 'Cannot transfer ownership to a suspended user account.')
  // Same rule as invites (user-provisioning.ts): an account nobody has shown owns its
  // mailbox may have been pre-registered by someone else, so it never gets a site handed
  // to it. Invites record a pending invitation instead; a transfer also moves the billing,
  // so it simply waits until the address is confirmed.
  if (await isUnclaimedAccount(db, newOwner.id, newOwner.emailVerified)) {
    refuse(409, 'That account hasn\'t confirmed its email address yet. Ask them to confirm it (Account page → Resend verification email), then try again.', 'owner_email_unverified')
  }

  const site = await findSite(primaryEvent, input.siteId)
  if (!site) throw notFound('Site not found')

  const [sub] = await db.select({
    id: hostingSubscriptions.id,
    ownerUserId: hostingSubscriptions.ownerUserId,
  })
    .from(hostingSubscriptions)
    .where(and(eq(hostingSubscriptions.hostedSiteId, site.id), ne(hostingSubscriptions.status, 'deleted')))
    .limit(1)

  const previousOwnerId = sub?.ownerUserId ?? null
  if (sub && sub.ownerUserId !== newOwner.id) {
    await db.update(hostingSubscriptions)
      .set({ ownerUserId: newOwner.id, updatedAt: new Date().toISOString() })
      .where(eq(hostingSubscriptions.id, sub.id))
  }

  if (!site.poolId) {
    await db.insert(userSiteRoles)
      .values({ id: ulid(), userId: newOwner.id, siteId: site.id, role: 'admin' })
      .onConflictDoUpdate({ target: [userSiteRoles.userId, userSiteRoles.siteId], set: { role: 'admin' } })
    if (input.removePreviousOwner && previousOwnerId && previousOwnerId !== newOwner.id) {
      await db.delete(userSiteRoles).where(and(eq(userSiteRoles.userId, previousOwnerId), eq(userSiteRoles.siteId, site.id)))
    }
  } else {
    const stub = poolAdminStub(primaryEvent, site.poolId)
    if (!stub || typeof stub.transferSiteOwner !== 'function') {
      throw badRequest(`Pool "${site.poolId}" does not support ownership transfer yet.`)
    }
    await callPool(stub.transferSiteOwner({
      protocol: POOL_PROTOCOL,
      siteId: site.id,
      newOwner: {
        id: newOwner.id,
        name: newOwner.name,
        email: newOwner.email,
        emailVerified: newOwner.emailVerified,
        image: newOwner.image ?? null,
      },
      previousOwnerId,
      removePreviousOwner: input.removePreviousOwner,
    }), `pool ${site.poolId}`)
  }

  await writeAuditLog(primaryEvent, input.actorUserId, {
    action: 'update',
    resource: 'site',
    resourceId: site.id,
    before: { ownerUserId: previousOwnerId },
    after: { ownerUserId: newOwner.id, newOwnerEmail: newOwner.email, removePreviousOwner: Boolean(input.removePreviousOwner) },
  })

  await sendTemplatedEmail(primaryEvent, {
    to: newOwner.email,
    subject: `You are now the owner of ${site.name}`,
    category: 'invite',
    template: {
      heading: 'Site ownership transferred',
      paragraphs: [
        `Hi ${newOwner.name},`,
        `Ownership of ${site.name} (${site.domain}) has been transferred to your account.`,
      ],
      action: { label: 'Open site admin', url: `https://${site.domain}/_nuxflow/auth/start?${new URLSearchParams({ return_to: '/admin' })}` },
    },
  }).catch(err => console.error('[site-transfer] Notification email failed:', err))

  return {
    ok: true,
    siteId: site.id,
    newOwnerId: newOwner.id,
    newOwnerEmail: newOwner.email,
    previousOwnerId,
  }
}

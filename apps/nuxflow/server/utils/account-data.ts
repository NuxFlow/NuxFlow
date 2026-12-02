import type { H3Event } from 'h3'
import { and, desc, eq, gt, inArray, ne, notInArray, or, sql } from 'drizzle-orm'
import {
  accounts, apiKeys, appointments, auditLogs, chatConversations, classPassHoldings,
  comments, contentItems, contentRevisions, emailMessages, eventResources, eventRsvps,
  formSubmissions, hostingSubscriptions, mailboxes, mailingListSubscribers, media,
  notificationPreferences, orderLines, orders, passkeys, sessions, siteSessions, sites,
  subscriptions, userSiteRoles, users, verifications,
} from '@nuxflow/db/schema'
import { buildGdprRedactionStatements } from '@nuxflow/db/queries'
import { useDb, type Db } from './db'
import { getConfiguredPaymentProvider } from './payments/resolve'
import { eventForSite } from './site-info'
import { rethrowAsProviderError } from './errors'
import { batchWithAudit, type buildAuditLogInsert } from './audit'
import { callPool, poolBindings } from './pools'
import { POOL_PROTOCOL, assertCompatibleProtocol } from './pool-admin'
import { httpError } from './response'
import { deleteSubmissionFiles } from './form-files'
import { getSignupSettings, normalizeEmail, removeEmailFromBrevoList } from './mailing-list'

/**
 * Account-wide actions — deleting an account and downloading its data — over one
 * database: the control plane's, or (on a hosting platform with member pools) each pool's,
 * which the control plane asks over the pool's private binding. Used by
 * DELETE /api/v1/account and GET /api/v1/account/data-export, and by a pool's
 * NuxflowPoolAdmin entrypoint.
 */

// ── Deleting an account ──────────────────────────────────────────────────────────────

/** Domains of the sites where this user is the only admin — they must hand over first. */
export async function soleAdminDomains(db: Db, userId: string): Promise<string[]> {
  const adminSites = await db.select({ siteId: userSiteRoles.siteId, domain: sites.domain })
    .from(userSiteRoles)
    .innerJoin(sites, eq(sites.id, userSiteRoles.siteId))
    .where(and(eq(userSiteRoles.userId, userId), eq(userSiteRoles.role, 'admin')))
  const domains: string[] = []
  for (const s of adminSites) {
    const [other] = await db.select({ n: sql<number>`count(*)` }).from(userSiteRoles).where(and(
      eq(userSiteRoles.siteId, s.siteId),
      ne(userSiteRoles.userId, userId),
      inArray(userSiteRoles.role, ['admin', 'super_admin']),
    ))
    if (!other?.n) domains.push(s.domain)
  }
  return domains
}

/** Subdomains/names of active hosting subscriptions owned by this user — must be cancelled first. */
export async function activeHostingSubscriptionSites(db: Db, userId: string): Promise<string[]> {
  const rows = await db.select({
    requestedSubdomain: hostingSubscriptions.requestedSubdomain,
    requestedSiteName: hostingSubscriptions.requestedSiteName,
  }).from(hostingSubscriptions).where(and(
    eq(hostingSubscriptions.ownerUserId, userId),
    notInArray(hostingSubscriptions.status, ['canceled', 'incomplete_expired', 'checkout']),
  ))
  return rows.map(r => r.requestedSiteName || r.requestedSubdomain)
}

/**
 * Cancels the user's paid memberships, each with its own site's payment credentials.
 * Throws if a provider refuses, so the account isn't deleted while still being billed.
 */
export async function cancelActiveSubscriptions(event: H3Event, userId: string): Promise<void> {
  const activeSubs = await useDb(event).select({
    siteId: subscriptions.siteId,
    provider: subscriptions.provider,
    providerSubscriptionId: subscriptions.providerSubscriptionId,
    domain: sites.domain,
  }).from(subscriptions)
    .innerJoin(sites, eq(sites.id, subscriptions.siteId))
    .where(and(eq(subscriptions.userId, userId), inArray(subscriptions.status, ['active', 'trialing', 'past_due', 'unpaid'])))

  for (const sub of activeSubs) {
    if (sub.providerSubscriptionId.startsWith('free_')) continue // no real provider behind a free-tier row
    try {
      const provider = await getConfiguredPaymentProvider(eventForSite(event, sub.siteId), sub.provider)
      await provider.cancelSubscription(sub.providerSubscriptionId)
    } catch (err) {
      rethrowAsProviderError(err, `cancellation (${sub.domain})`)
    }
  }
}

/**
 * Removes external R2 form attachments and mailing-list subscriptions (including Brevo)
 * belonging to the deleted user before `eraseUser()` runs the D1 batch.
 */
export async function cleanupUserExternalAndEmailData(
  event: H3Event,
  db: Db,
  userId: string,
  userEmail?: string | null,
): Promise<void> {
  // 1. Delete uploaded form submission files & drawn signatures in R2
  const fileSubs = await db.select({
    id: formSubmissions.id,
    siteId: formSubmissions.siteId,
    formId: formSubmissions.formId,
  }).from(formSubmissions)
    .where(and(eq(formSubmissions.userId, userId), gt(formSubmissions.storedBytes, 0)))

  const bySiteForm = new Map<string, { siteId: string; formId: string; ids: string[] }>()
  for (const s of fileSubs) {
    const key = `${s.siteId}:${s.formId}`
    let group = bySiteForm.get(key)
    if (!group) {
      group = { siteId: s.siteId, formId: s.formId, ids: [] }
      bySiteForm.set(key, group)
    }
    group.ids.push(s.id)
  }
  for (const group of bySiteForm.values()) {
    await deleteSubmissionFiles(event, group.siteId, group.formId, group.ids)
  }

  // 2. Remove mailing list subscriptions matching this account's verified email
  const email = userEmail ? normalizeEmail(userEmail) : ''
  if (!email) return
  const subRows = await db.select({ id: mailingListSubscribers.id, siteId: mailingListSubscribers.siteId })
    .from(mailingListSubscribers)
    .where(eq(mailingListSubscribers.email, email))

  for (const row of subRows) {
    try {
      const siteEvent = eventForSite(event, row.siteId)
      const settings = await getSignupSettings(siteEvent)
      if (settings.brevoListId) {
        await removeEmailFromBrevoList(siteEvent, settings.brevoListId, email)
      }
    } catch (err) {
      console.error('[account] Brevo removal during account deletion failed:', err)
    }
  }
  if (subRows.length > 0) {
    await db.delete(mailingListSubscribers).where(eq(mailingListSubscribers.email, email))
  }
}

/** Redacts what the user wrote (GDPR) and deletes the user, cascading the rest. */
export async function eraseUser(
  db: Db,
  userId: string,
  auditInsert: ReturnType<typeof buildAuditLogInsert> = null,
  userEmail?: string | null,
): Promise<void> {
  const email = userEmail ? normalizeEmail(userEmail) : ''
  const extraStatements = [
    db.update(orders).set({ userId: null }).where(eq(orders.userId, userId)),
    db.update(eventResources).set({ userId: null }).where(eq(eventResources.userId, userId)),
    db.delete(hostingSubscriptions).where(and(eq(hostingSubscriptions.ownerUserId, userId), eq(hostingSubscriptions.status, 'checkout'))),
    ...(email
      ? [
          db.update(comments).set({ body: '[deleted]', guestName: null, guestEmail: null }).where(eq(comments.guestEmail, email)),
          db.delete(verifications).where(eq(verifications.identifier, email)),
        ]
      : []),
  ]
  await batchWithAudit(
    db,
    [...buildGdprRedactionStatements(db, userId), ...extraStatements, db.delete(users).where(eq(users.id, userId))],
    auditInsert,
  )
}

/** Asks every pool where the user is a site's only admin. A pool that can't be reached stops the deletion. */
export async function soleAdminDomainsInPools(event: H3Event, userId: string): Promise<string[]> {
  const answers = await Promise.all(poolBindings(event).map(async ({ binding, stub }) => {
    try {
      return (await callPool(stub.accountDeletionCheck({ protocol: POOL_PROTOCOL, userId }), binding)).soleAdminDomains
    } catch (err) {
      console.error(`[account] ${binding} couldn't be checked before deleting an account:`, err)
      throw httpError({ status: 503, message: 'Part of the platform can\'t be reached right now, so your account can\'t be deleted completely. Please try again in a few minutes.' })
    }
  }))
  return answers.flat()
}

/** Cancels and erases the user's data in every pool. Throws on the first pool that can't. */
export async function deleteAccountInPools(event: H3Event, userId: string, userEmail?: string | null): Promise<void> {
  for (const { binding, stub } of poolBindings(event)) {
    try {
      await callPool(stub.deleteAccount({ protocol: POOL_PROTOCOL, userId, userEmail }), binding)
    } catch (err) {
      console.error(`[account] Deleting an account in ${binding} failed:`, err)
      throw httpError({
        status: 502,
        message: `Your account couldn't be removed from every site yet (${err instanceof Error ? err.message : 'a site couldn\'t be reached'}). It still exists — please try again, and the rest will be finished.`,
      })
    }
  }
}

// ── Downloading an account's data ────────────────────────────────────────────────────

const EXPORT_ROW_LIMIT = 2000

export async function collectUserData(db: Db, userId: string, userEmail?: string | null) {
  let email = userEmail ? normalizeEmail(userEmail) : ''
  if (!email) {
    const [u] = await db.select({ email: users.email }).from(users).where(eq(users.id, userId)).limit(1)
    email = u?.email ? normalizeEmail(u.email) : ''
  }

  const [
    siteRoles,
    authoredContent,
    authoredRevisions,
    uploadedMedia,
    authoredComments,
    submissions,
    subs,
    keys,
    logs,
    userOrders,
    hostingSubs,
    notifPrefs,
    postMailboxes,
    userPasskeys,
    linkedAccounts,
    userSessions,
    userSiteSessions,
    userAppointments,
    userRsvps,
    userPasses,
    mailingSubs,
    chatLeads,
    guestComments,
    inboxMsgs,
  ] = await Promise.all([
    db.select({
      siteId: userSiteRoles.siteId,
      role: userSiteRoles.role,
      createdAt: userSiteRoles.createdAt,
      siteName: sites.name,
      siteDomain: sites.domain,
    }).from(userSiteRoles)
      .innerJoin(sites, eq(sites.id, userSiteRoles.siteId))
      .where(eq(userSiteRoles.userId, userId)),

    db.select({
      id: contentItems.id, siteId: contentItems.siteId, title: contentItems.title,
      slug: contentItems.slug, status: contentItems.status, createdAt: contentItems.createdAt,
    }).from(contentItems).where(eq(contentItems.authorId, userId)).limit(EXPORT_ROW_LIMIT),

    db.select({
      id: contentRevisions.id, itemId: contentRevisions.itemId, title: contentRevisions.title,
      createdAt: contentRevisions.createdAt,
    }).from(contentRevisions).where(eq(contentRevisions.authorId, userId)).limit(EXPORT_ROW_LIMIT),

    db.select({
      id: media.id, siteId: media.siteId, filename: media.originalName, url: media.url,
      createdAt: media.createdAt,
    }).from(media).where(eq(media.uploadedBy, userId)).limit(EXPORT_ROW_LIMIT),

    db.select({
      id: comments.id, siteId: comments.siteId, itemId: comments.itemId, body: comments.body,
      status: comments.status, createdAt: comments.createdAt,
    }).from(comments).where(eq(comments.authorId, userId)).limit(EXPORT_ROW_LIMIT),

    db.select({
      id: formSubmissions.id, siteId: formSubmissions.siteId, formId: formSubmissions.formId,
      data: formSubmissions.data, createdAt: formSubmissions.createdAt,
    }).from(formSubmissions).where(eq(formSubmissions.userId, userId)).limit(EXPORT_ROW_LIMIT),

    db.select({
      id: subscriptions.id, siteId: subscriptions.siteId, provider: subscriptions.provider,
      status: subscriptions.status, tierId: subscriptions.tierId,
      currentPeriodStart: subscriptions.currentPeriodStart, currentPeriodEnd: subscriptions.currentPeriodEnd,
      cancelAtPeriodEnd: subscriptions.cancelAtPeriodEnd, createdAt: subscriptions.createdAt,
    }).from(subscriptions).where(eq(subscriptions.userId, userId)),

    db.select({
      id: apiKeys.id, siteId: apiKeys.siteId, name: apiKeys.name, scopes: apiKeys.scopes,
      lastUsedAt: apiKeys.lastUsedAt, createdAt: apiKeys.createdAt,
    }).from(apiKeys).where(eq(apiKeys.userId, userId)),

    db.select({
      id: auditLogs.id, siteId: auditLogs.siteId, action: auditLogs.action,
      resource: auditLogs.resource, resourceId: auditLogs.resourceId, createdAt: auditLogs.createdAt,
    }).from(auditLogs).where(eq(auditLogs.userId, userId)).orderBy(desc(auditLogs.createdAt)).limit(EXPORT_ROW_LIMIT),

    db.select({
      id: orders.id, siteId: orders.siteId, number: orders.number, status: orders.status,
      email: orders.email, name: orders.name, currency: orders.currency, totalMinor: orders.totalMinor,
      shippingAddress: orders.shippingAddress, fulfilment: orders.fulfilment, deliveryMethod: orders.deliveryMethod, collectAt: orders.collectAt,
      paidAt: orders.paidAt, createdAt: orders.createdAt,
    }).from(orders).where(email ? or(eq(orders.userId, userId), eq(orders.email, email)) : eq(orders.userId, userId)).limit(EXPORT_ROW_LIMIT),

    db.select({
      id: hostingSubscriptions.id, planId: hostingSubscriptions.planId, interval: hostingSubscriptions.interval,
      status: hostingSubscriptions.status, requestedSubdomain: hostingSubscriptions.requestedSubdomain,
      requestedSiteName: hostingSubscriptions.requestedSiteName, hostedSiteId: hostingSubscriptions.hostedSiteId,
      currentPeriodEnd: hostingSubscriptions.currentPeriodEnd, createdAt: hostingSubscriptions.createdAt,
    }).from(hostingSubscriptions).where(eq(hostingSubscriptions.ownerUserId, userId)).limit(EXPORT_ROW_LIMIT),

    db.select({
      siteId: notificationPreferences.siteId, type: notificationPreferences.type,
      email: notificationPreferences.email, push: notificationPreferences.push, updatedAt: notificationPreferences.updatedAt,
    }).from(notificationPreferences).where(eq(notificationPreferences.userId, userId)),

    db.select({
      id: mailboxes.id, siteId: mailboxes.siteId, name: mailboxes.name, enabled: mailboxes.enabled,
      createdAt: mailboxes.createdAt,
    }).from(mailboxes).where(and(eq(mailboxes.userId, userId), eq(mailboxes.kind, 'post'))),

    db.select({
      id: passkeys.id, name: passkeys.name, deviceType: passkeys.deviceType,
      backedUp: passkeys.backedUp, createdAt: passkeys.createdAt,
    }).from(passkeys).where(eq(passkeys.userId, userId)),

    db.select({
      id: accounts.id, providerId: accounts.providerId, createdAt: accounts.createdAt,
    }).from(accounts).where(eq(accounts.userId, userId)),

    db.select({
      id: sessions.id, ipAddress: sessions.ipAddress, userAgent: sessions.userAgent,
      expiresAt: sessions.expiresAt, createdAt: sessions.createdAt,
    }).from(sessions).where(eq(sessions.userId, userId)),

    db.select({
      id: siteSessions.id, siteId: siteSessions.siteId, ipAddress: siteSessions.ipAddress,
      userAgent: siteSessions.userAgent, expiresAt: siteSessions.expiresAt, createdAt: siteSessions.createdAt,
    }).from(siteSessions).where(eq(siteSessions.userId, userId)),

    email
      ? db.select({
          id: appointments.id, siteId: appointments.siteId, serviceName: appointments.serviceName,
          startsAt: appointments.startsAt, endsAt: appointments.endsAt, status: appointments.status,
          name: appointments.name, email: appointments.email, phone: appointments.phone, note: appointments.note,
          createdAt: appointments.createdAt,
        }).from(appointments).where(eq(appointments.email, email)).limit(EXPORT_ROW_LIMIT)
      : Promise.resolve([]),

    email
      ? db.select({
          id: eventRsvps.id, siteId: eventRsvps.siteId, contentItemId: eventRsvps.contentItemId,
          occurrenceDate: eventRsvps.occurrenceDate, seats: eventRsvps.seats, status: eventRsvps.status,
          name: eventRsvps.name, email: eventRsvps.email, createdAt: eventRsvps.createdAt,
        }).from(eventRsvps).where(eq(eventRsvps.email, email)).limit(EXPORT_ROW_LIMIT)
      : Promise.resolve([]),

    email
      ? db.select({
          id: classPassHoldings.id, siteId: classPassHoldings.siteId, passName: classPassHoldings.passName,
          creditsTotal: classPassHoldings.creditsTotal, creditsUsed: classPassHoldings.creditsUsed,
          status: classPassHoldings.status, expiresAt: classPassHoldings.expiresAt, createdAt: classPassHoldings.createdAt,
        }).from(classPassHoldings).where(eq(classPassHoldings.email, email)).limit(EXPORT_ROW_LIMIT)
      : Promise.resolve([]),

    email
      ? db.select({
          id: mailingListSubscribers.id, siteId: mailingListSubscribers.siteId, status: mailingListSubscribers.status,
          source: mailingListSubscribers.source, consentText: mailingListSubscribers.consentText,
          confirmedAt: mailingListSubscribers.confirmedAt, unsubscribedAt: mailingListSubscribers.unsubscribedAt,
          createdAt: mailingListSubscribers.createdAt,
        }).from(mailingListSubscribers).where(eq(mailingListSubscribers.email, email)).limit(EXPORT_ROW_LIMIT)
      : Promise.resolve([]),

    email
      ? db.select({
          id: chatConversations.id, siteId: chatConversations.siteId, pagePath: chatConversations.pagePath,
          leadName: chatConversations.leadName, leadEmail: chatConversations.leadEmail, leadAt: chatConversations.leadAt,
          createdAt: chatConversations.createdAt,
        }).from(chatConversations).where(eq(chatConversations.leadEmail, email)).limit(EXPORT_ROW_LIMIT)
      : Promise.resolve([]),

    email
      ? db.select({
          id: comments.id, siteId: comments.siteId, itemId: comments.itemId, body: comments.body,
          guestName: comments.guestName, status: comments.status, createdAt: comments.createdAt,
        }).from(comments).where(eq(comments.guestEmail, email)).limit(EXPORT_ROW_LIMIT)
      : Promise.resolve([]),

    email
      ? db.select({
          id: emailMessages.id, siteId: emailMessages.siteId, direction: emailMessages.direction,
          fromAddress: emailMessages.fromAddress, toAddress: emailMessages.toAddress,
          subject: emailMessages.subject, snippet: emailMessages.snippet, createdAt: emailMessages.createdAt,
        }).from(emailMessages).where(or(eq(emailMessages.fromAddress, email), eq(emailMessages.toAddress, email))).limit(EXPORT_ROW_LIMIT)
      : Promise.resolve([]),
  ])

  const orderIds = userOrders.map(o => o.id)
  const linesByOrder = new Map<string, Array<{ name: string; quantity: number; unitMinor: number; totalMinor: number }>>()
  if (orderIds.length) {
    const lines = await db.select({
      orderId: orderLines.orderId, name: orderLines.name, quantity: orderLines.quantity,
      unitMinor: orderLines.unitMinor, totalMinor: orderLines.totalMinor,
    }).from(orderLines).where(inArray(orderLines.orderId, orderIds.slice(0, 90)))
    for (const l of lines) {
      const list = linesByOrder.get(l.orderId) ?? []
      list.push({ name: l.name, quantity: l.quantity, unitMinor: l.unitMinor, totalMinor: l.totalMinor })
      linesByOrder.set(l.orderId, list)
    }
  }
  const ordersWithLines = userOrders.map(o => ({ ...o, lines: linesByOrder.get(o.id) ?? [] }))

  const isTruncated = (rows: unknown[]) => rows.length >= EXPORT_ROW_LIMIT
  return {
    siteRoles,
    authoredContent,
    authoredContentTruncated: isTruncated(authoredContent),
    authoredRevisions,
    authoredRevisionsTruncated: isTruncated(authoredRevisions),
    uploadedMedia,
    uploadedMediaTruncated: isTruncated(uploadedMedia),
    comments: authoredComments,
    commentsTruncated: isTruncated(authoredComments),
    guestComments,
    formSubmissions: submissions,
    formSubmissionsTruncated: isTruncated(submissions),
    subscriptions: subs,
    orders: ordersWithLines,
    hostingSubscriptions: hostingSubs,
    appointments: userAppointments,
    eventRsvps: userRsvps,
    classPassHoldings: userPasses,
    mailingListSubscriptions: mailingSubs,
    chatLeads,
    inboxMessages: inboxMsgs,
    notificationPreferences: notifPrefs,
    postByEmailAddresses: postMailboxes,
    passkeys: userPasskeys,
    linkedAccounts,
    sessions: userSessions,
    siteSessions: userSiteSessions,
    apiKeys: keys,
    auditLog: logs,
    auditLogTruncated: isTruncated(logs),
  }
}

export type UserData = Awaited<ReturnType<typeof collectUserData>>

/** One export from several databases: lists joined, a section truncated anywhere stays flagged. */
export function mergeUserData(parts: UserData[]): UserData {
  const [first, ...rest] = parts
  const merged = structuredClone(first!) as Record<string, unknown>
  for (const part of rest) {
    for (const [key, value] of Object.entries(part)) {
      if (Array.isArray(value)) {
        const cur = Array.isArray(merged[key]) ? (merged[key] as unknown[]) : []
        merged[key] = [...cur, ...value]
      }
      else {
        merged[key] = Boolean(merged[key]) || Boolean(value)
      }
    }
  }
  return merged as UserData
}

/** The user's data from every pool, plus the pools that couldn't be reached (so the export says it's incomplete). */
export async function collectUserDataFromPools(event: H3Event, userId: string, userEmail?: string | null): Promise<{ parts: UserData[]; unreachable: string[] }> {
  const unreachable: string[] = []
  const parts = await Promise.all(poolBindings(event).map(async ({ binding, stub }) => {
    try {
      return await callPool(stub.exportUserData({ protocol: POOL_PROTOCOL, userId, userEmail }), binding)
    } catch (err) {
      console.error(`[account] Couldn't export ${binding}'s data for a user:`, err)
      unreachable.push(binding)
      return null
    }
  }))
  return { parts: parts.filter((p): p is UserData => !!p), unreachable }
}

// ── Answers a member pool gives its control plane (NuxflowPoolAdmin) ─────────────────

export async function poolAccountDeletionCheck(event: H3Event, input: { protocol: number; userId: string }): Promise<{ soleAdminDomains: string[] }> {
  assertCompatibleProtocol(input.protocol)
  return { soleAdminDomains: await soleAdminDomains(useDb(event), input.userId) }
}

/**
 * The user's account is being deleted on the control plane: cancel their memberships here
 * and erase their copy and data. Safe to repeat (a user already gone is a no-op).
 */
export async function poolDeleteAccount(event: H3Event, input: { protocol: number; userId: string; userEmail?: string | null }): Promise<{ deleted: boolean }> {
  assertCompatibleProtocol(input.protocol)
  const db = useDb(event)
  const [user] = await db.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, input.userId)).limit(1)
  const email = user?.email ?? input.userEmail ?? null
  if (!user) {
    if (email) await cleanupUserExternalAndEmailData(event, db, input.userId, email)
    return { deleted: false }
  }
  await cancelActiveSubscriptions(event, input.userId)
  await cleanupUserExternalAndEmailData(event, db, input.userId, email)
  await eraseUser(db, input.userId, null, email)
  return { deleted: true }
}

export async function poolExportUserData(event: H3Event, input: { protocol: number; userId: string; userEmail?: string | null }): Promise<UserData> {
  assertCompatibleProtocol(input.protocol)
  return collectUserData(useDb(event), input.userId, input.userEmail)
}

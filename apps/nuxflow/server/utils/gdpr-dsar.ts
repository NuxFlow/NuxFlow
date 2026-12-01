import type { H3Event } from 'h3'
import { and, desc, eq, inArray, or } from 'drizzle-orm'
import {
  appointments, chatConversations, chatMessages, classPassHoldings, comments,
  emailMessages, eventRsvps, formSubmissions, mailingListSubscribers, orderLines,
  orders, userSiteRoles, users,
} from '@nuxflow/db/schema'
import { useDb, type Db } from './db'
import { getSignupSettings, normalizeEmail, removeEmailFromBrevoList } from './mailing-list'
import { deleteSubmissionFiles } from './form-files'
import { deleteEmailObjectsBatch } from './inbox'
import { creditsLeft } from './class-passes'
import { writeAuditLog } from './audit'
import { sha256Hex } from './buffer'
import { validationError } from './response'
import { EMAIL_RE } from '../../shared/lib/email'

const DSAR_LIMIT = 1000

function normalizeAndValidateEmail(raw: string): string {
  const email = normalizeEmail(raw)
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    throw validationError('Enter a valid email address.')
  }
  return email
}

function submissionMatchesEmail(data: Record<string, unknown> | null | undefined, email: string): boolean {
  if (!data) return false
  for (const val of Object.values(data)) {
    if (typeof val === 'string' && normalizeEmail(val) === email) return true
  }
  return false
}

export interface DsarLookupResult {
  email: string
  exportedAt: string
  counts: {
    siteRoles: number
    comments: number
    formSubmissions: number
    mailingList: number
    eventRsvps: number
    appointments: number
    classPasses: number
    orders: number
    chatConversations: number
    inboxMessages: number
  }
  warnings: {
    activePaidRsvps: number
    activePaidAppointments: number
    activePaidPasses: number
    staffRole: string | null
  }
  data: {
    user: { id: string; name: string; email: string; role: string; createdAt: string } | null
    comments: Array<{ id: string; itemId: string; body: string; guestName: string | null; guestEmail: string | null; status: string; createdAt: string }>
    formSubmissions: Array<{ id: string; formId: string; status: string; data: Record<string, unknown>; createdAt: string }>
    mailingList: Array<{ id: string; status: string; source: string; consentText: string | null; confirmedAt: string | null; unsubscribedAt: string | null; createdAt: string }>
    eventRsvps: Array<{ id: string; contentItemId: string; occurrenceDate: string; seats: number; status: string; paymentStatus: string | null; name: string; email: string; createdAt: string }>
    appointments: Array<{ id: string; serviceName: string; startsAt: string; endsAt: string; status: string; paymentStatus: string | null; name: string; email: string; phone: string; note: string; createdAt: string }>
    classPasses: Array<{ id: string; passName: string; creditsTotal: number; creditsUsed: number; status: string; amountPaid: number; expiresAt: string | null; email: string; createdAt: string }>
    orders: Array<{ id: string; number: number; status: string; email: string; name: string; currency: string; totalMinor: number; shippingAddress: unknown; createdAt: string; lines: Array<{ name: string; quantity: number; unitMinor: number; totalMinor: number }> }>
    chatConversations: Array<{ id: string; pagePath: string; leadName: string | null; leadEmail: string | null; createdAt: string; messages: Array<{ role: string; text: string; createdAt: string }> }>
    inboxMessages: Array<{ id: string; direction: string; fromAddress: string; toAddress: string; subject: string; snippet: string; createdAt: string }>
  }
}

/**
 * Finds every site-scoped record associated with `rawEmail` for GDPR Article 15 / 20
 * Data Subject Access Requests. Strictly scoped to `siteId`.
 */
export async function lookupSubjectByEmail(db: Db, siteId: string, rawEmail: string): Promise<DsarLookupResult> {
  const email = normalizeAndValidateEmail(rawEmail)

  const [userRow] = await db.select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .where(eq(users.email, email))
    .limit(1)

  const [siteRoleRow] = userRow
    ? await db.select({ role: userSiteRoles.role, createdAt: userSiteRoles.createdAt })
        .from(userSiteRoles)
        .where(and(eq(userSiteRoles.siteId, siteId), eq(userSiteRoles.userId, userRow.id)))
        .limit(1)
    : [undefined]

  const [
    commentRows,
    siteFormRows,
    mailingRows,
    rsvpRows,
    apptRows,
    passRows,
    orderRows,
    chatRows,
    inboxRows,
  ] = await Promise.all([
    db.select({
      id: comments.id, itemId: comments.itemId, body: comments.body,
      guestName: comments.guestName, guestEmail: comments.guestEmail,
      status: comments.status, createdAt: comments.createdAt,
    }).from(comments).where(and(
      eq(comments.siteId, siteId),
      userRow ? or(eq(comments.guestEmail, email), eq(comments.authorId, userRow.id)) : eq(comments.guestEmail, email),
    )).limit(DSAR_LIMIT),

    db.select({
      id: formSubmissions.id, formId: formSubmissions.formId, status: formSubmissions.status,
      userId: formSubmissions.userId, data: formSubmissions.data, createdAt: formSubmissions.createdAt,
    }).from(formSubmissions)
      .where(eq(formSubmissions.siteId, siteId))
      .orderBy(desc(formSubmissions.createdAt))
      .limit(DSAR_LIMIT),

    db.select({
      id: mailingListSubscribers.id, status: mailingListSubscribers.status, source: mailingListSubscribers.source,
      consentText: mailingListSubscribers.consentText, confirmedAt: mailingListSubscribers.confirmedAt,
      unsubscribedAt: mailingListSubscribers.unsubscribedAt, createdAt: mailingListSubscribers.createdAt,
    }).from(mailingListSubscribers)
      .where(and(eq(mailingListSubscribers.siteId, siteId), eq(mailingListSubscribers.email, email)))
      .limit(DSAR_LIMIT),

    db.select({
      id: eventRsvps.id, contentItemId: eventRsvps.contentItemId, occurrenceDate: eventRsvps.occurrenceDate,
      seats: eventRsvps.seats, status: eventRsvps.status, paymentStatus: eventRsvps.paymentStatus,
      name: eventRsvps.name, email: eventRsvps.email, createdAt: eventRsvps.createdAt,
    }).from(eventRsvps)
      .where(and(eq(eventRsvps.siteId, siteId), eq(eventRsvps.email, email)))
      .limit(DSAR_LIMIT),

    db.select({
      id: appointments.id, serviceName: appointments.serviceName, startsAt: appointments.startsAt,
      endsAt: appointments.endsAt, status: appointments.status, paymentStatus: appointments.paymentStatus,
      name: appointments.name, email: appointments.email, phone: appointments.phone,
      note: appointments.note, createdAt: appointments.createdAt,
    }).from(appointments)
      .where(and(eq(appointments.siteId, siteId), eq(appointments.email, email)))
      .limit(DSAR_LIMIT),

    db.select({
      id: classPassHoldings.id, passName: classPassHoldings.passName, creditsTotal: classPassHoldings.creditsTotal,
      creditsUsed: classPassHoldings.creditsUsed, status: classPassHoldings.status,
      amountPaid: classPassHoldings.amountPaid, expiresAt: classPassHoldings.expiresAt,
      email: classPassHoldings.email, createdAt: classPassHoldings.createdAt,
    }).from(classPassHoldings)
      .where(and(eq(classPassHoldings.siteId, siteId), eq(classPassHoldings.email, email)))
      .limit(DSAR_LIMIT),

    db.select({
      id: orders.id, number: orders.number, status: orders.status, email: orders.email,
      name: orders.name, currency: orders.currency, totalMinor: orders.totalMinor,
      shippingAddress: orders.shippingAddress, createdAt: orders.createdAt,
    }).from(orders)
      .where(and(
        eq(orders.siteId, siteId),
        userRow ? or(eq(orders.email, email), eq(orders.userId, userRow.id)) : eq(orders.email, email),
      ))
      .limit(DSAR_LIMIT),

    db.select({
      id: chatConversations.id, pagePath: chatConversations.pagePath,
      leadName: chatConversations.leadName, leadEmail: chatConversations.leadEmail,
      createdAt: chatConversations.createdAt,
    }).from(chatConversations)
      .where(and(eq(chatConversations.siteId, siteId), eq(chatConversations.leadEmail, email)))
      .limit(DSAR_LIMIT),

    db.select({
      id: emailMessages.id, direction: emailMessages.direction, fromAddress: emailMessages.fromAddress,
      toAddress: emailMessages.toAddress, subject: emailMessages.subject,
      snippet: emailMessages.snippet, createdAt: emailMessages.createdAt,
    }).from(emailMessages)
      .where(and(
        eq(emailMessages.siteId, siteId),
        or(eq(emailMessages.fromAddress, email), eq(emailMessages.toAddress, email)),
      ))
      .limit(DSAR_LIMIT),
  ])

  const matchedSubmissions = siteFormRows
    .filter(s => (userRow && s.userId === userRow.id) || submissionMatchesEmail(s.data, email))
    .map(({ userId: _u, ...rest }) => rest)

  const orderIds = orderRows.map(o => o.id)
  const linesByOrder = new Map<string, Array<{ name: string; quantity: number; unitMinor: number; totalMinor: number }>>()
  if (orderIds.length) {
    const lines = await db.select({
      orderId: orderLines.orderId, name: orderLines.name, quantity: orderLines.quantity,
      unitMinor: orderLines.unitMinor, totalMinor: orderLines.totalMinor,
    }).from(orderLines).where(and(eq(orderLines.siteId, siteId), inArray(orderLines.orderId, orderIds.slice(0, 90))))
    for (const l of lines) {
      const list = linesByOrder.get(l.orderId) ?? []
      list.push({ name: l.name, quantity: l.quantity, unitMinor: l.unitMinor, totalMinor: l.totalMinor })
      linesByOrder.set(l.orderId, list)
    }
  }

  const chatIds = chatRows.map(c => c.id)
  const messagesByChat = new Map<string, Array<{ role: string; text: string; createdAt: string }>>()
  if (chatIds.length) {
    const msgs = await db.select({
      conversationId: chatMessages.conversationId, role: chatMessages.role,
      text: chatMessages.text, createdAt: chatMessages.createdAt,
    }).from(chatMessages).where(and(eq(chatMessages.siteId, siteId), inArray(chatMessages.conversationId, chatIds.slice(0, 90))))
    for (const m of msgs) {
      const list = messagesByChat.get(m.conversationId) ?? []
      list.push({ role: m.role, text: m.text, createdAt: m.createdAt })
      messagesByChat.set(m.conversationId, list)
    }
  }

  const staffRole = siteRoleRow && !['member', 'viewer'].includes(siteRoleRow.role) ? siteRoleRow.role : null

  return {
    email,
    exportedAt: new Date().toISOString(),
    counts: {
      siteRoles: siteRoleRow ? 1 : 0,
      comments: commentRows.length,
      formSubmissions: matchedSubmissions.length,
      mailingList: mailingRows.length,
      eventRsvps: rsvpRows.length,
      appointments: apptRows.length,
      classPasses: passRows.length,
      orders: orderRows.length,
      chatConversations: chatRows.length,
      inboxMessages: inboxRows.length,
    },
    warnings: {
      activePaidRsvps: rsvpRows.filter(r => r.status !== 'cancelled' && r.paymentStatus === 'paid').length,
      activePaidAppointments: apptRows.filter(a => a.status !== 'cancelled' && a.paymentStatus === 'paid').length,
      activePaidPasses: passRows.filter(p => p.status === 'active' && creditsLeft(p) > 0 && p.amountPaid > 0).length,
      staffRole,
    },
    data: {
      user: userRow && siteRoleRow ? { ...userRow, role: siteRoleRow.role, createdAt: siteRoleRow.createdAt } : null,
      comments: commentRows,
      formSubmissions: matchedSubmissions,
      mailingList: mailingRows,
      eventRsvps: rsvpRows,
      appointments: apptRows,
      classPasses: passRows,
      orders: orderRows.map(o => ({ ...o, lines: linesByOrder.get(o.id) ?? [] })),
      chatConversations: chatRows.map(c => ({ ...c, messages: messagesByChat.get(c.id) ?? [] })),
      inboxMessages: inboxRows,
    },
  }
}

export interface DsarEraseResult {
  email: string
  deleted: {
    commentsRedacted: number
    formSubmissions: number
    mailingList: number
    eventRsvps: number
    appointments: number
    classPasses: number
    chatConversations: number
    inboxMessages: number
    ordersAnonymized: number
    siteMembershipRemoved: boolean
  }
  skipped: {
    paidRsvps: number
    paidAppointments: number
    paidPasses: number
    retainedOrders: number
    staffRolePreserved: boolean
  }
}

/**
 * Erases or redacts all eligible site-scoped personal data for `rawEmail` (GDPR Art. 17).
 * Preserves active paid bookings/passes until refunded/cancelled, and preserves order
 * accounting records unless `anonymizeOrders` is explicitly requested.
 */
export async function eraseSubjectByEmail(
  event: H3Event,
  siteId: string,
  rawEmail: string,
  opts: { anonymizeOrders: boolean; actorUserId: string },
): Promise<DsarEraseResult> {
  const db = useDb(event)
  const email = normalizeAndValidateEmail(rawEmail)
  const lookup = await lookupSubjectByEmail(db, siteId, email)

  const [userRow] = await db.select({ id: users.id })
    .from(users)
    .where(eq(users.email, email))
    .limit(1)

  // 1. Mailing list + Brevo removal
  let mailingDeleted = 0
  if (lookup.data.mailingList.length) {
    const settings = await getSignupSettings(event)
    if (settings.brevoListId) {
      await removeEmailFromBrevoList(event, settings.brevoListId, email).catch((err) => {
        console.error('[gdpr-dsar] Brevo removal failed:', err)
      })
    }
    await db.delete(mailingListSubscribers).where(and(eq(mailingListSubscribers.siteId, siteId), eq(mailingListSubscribers.email, email)))
    mailingDeleted = lookup.data.mailingList.length
  }

  // 2. Form submissions + R2 files
  const byForm = new Map<string, string[]>()
  for (const s of lookup.data.formSubmissions) {
    const ids = byForm.get(s.formId) ?? []
    ids.push(s.id)
    byForm.set(s.formId, ids)
  }
  for (const [formId, ids] of byForm) {
    await deleteSubmissionFiles(event, siteId, formId, ids)
    await db.delete(formSubmissions).where(and(eq(formSubmissions.siteId, siteId), inArray(formSubmissions.id, ids)))
  }

  // 3. Comments redaction
  if (lookup.data.comments.length) {
    const commentIds = lookup.data.comments.map(c => c.id)
    await db.update(comments)
      .set({ body: '[deleted]', guestName: null, guestEmail: null, authorId: null })
      .where(and(eq(comments.siteId, siteId), inArray(comments.id, commentIds)))
  }

  // 4. Event RSVPs (skip active paid ones)
  const erasableRsvpIds = lookup.data.eventRsvps
    .filter(r => !(r.status !== 'cancelled' && r.paymentStatus === 'paid'))
    .map(r => r.id)
  if (erasableRsvpIds.length) {
    await db.delete(eventRsvps).where(and(eq(eventRsvps.siteId, siteId), inArray(eventRsvps.id, erasableRsvpIds)))
  }

  // 5. Appointments (skip active paid ones)
  const erasableApptIds = lookup.data.appointments
    .filter(a => !(a.status !== 'cancelled' && a.paymentStatus === 'paid'))
    .map(a => a.id)
  if (erasableApptIds.length) {
    await db.delete(appointments).where(and(eq(appointments.siteId, siteId), inArray(appointments.id, erasableApptIds)))
  }

  // 6. Class passes (skip active paid passes with unused credits)
  const erasablePassIds = lookup.data.classPasses
    .filter(p => !(p.status === 'active' && creditsLeft(p) > 0 && p.amountPaid > 0))
    .map(p => p.id)
  if (erasablePassIds.length) {
    await db.delete(classPassHoldings).where(and(eq(classPassHoldings.siteId, siteId), inArray(classPassHoldings.id, erasablePassIds)))
  }

  // 7. Chat conversations (messages cascade)
  if (lookup.data.chatConversations.length) {
    const chatIds = lookup.data.chatConversations.map(c => c.id)
    await db.delete(chatConversations).where(and(eq(chatConversations.siteId, siteId), inArray(chatConversations.id, chatIds)))
  }

  // 8. Inbox messages + R2 objects
  if (lookup.data.inboxMessages.length) {
    const msgIds = lookup.data.inboxMessages.map(m => m.id)
    const r2Rows = await db.select({ rawKey: emailMessages.rawKey, attachments: emailMessages.attachments })
      .from(emailMessages)
      .where(and(eq(emailMessages.siteId, siteId), inArray(emailMessages.id, msgIds)))
    await db.delete(emailMessages).where(and(eq(emailMessages.siteId, siteId), inArray(emailMessages.id, msgIds)))
    await deleteEmailObjectsBatch(event, r2Rows)
  }

  // 9. Orders anonymization (if requested)
  let ordersAnonymized = 0
  if (opts.anonymizeOrders && lookup.data.orders.length) {
    const orderIds = lookup.data.orders.map(o => o.id)
    await db.update(orders).set({
      email: 'erased@redacted.invalid',
      name: '[erased]',
      shippingAddress: null,
      notes: null,
      userId: null,
    }).where(and(eq(orders.siteId, siteId), inArray(orders.id, orderIds)))
    ordersAnonymized = orderIds.length
  }

  // 10. Remove member/viewer site role (never auto-remove staff roles)
  let siteMembershipRemoved = false
  if (userRow && lookup.data.user && ['member', 'viewer'].includes(lookup.data.user.role)) {
    await db.delete(userSiteRoles).where(and(eq(userSiteRoles.siteId, siteId), eq(userSiteRoles.userId, userRow.id)))
    siteMembershipRemoved = true
  }

  const result: DsarEraseResult = {
    email,
    deleted: {
      commentsRedacted: lookup.data.comments.length,
      formSubmissions: lookup.data.formSubmissions.length,
      mailingList: mailingDeleted,
      eventRsvps: erasableRsvpIds.length,
      appointments: erasableApptIds.length,
      classPasses: erasablePassIds.length,
      chatConversations: lookup.data.chatConversations.length,
      inboxMessages: lookup.data.inboxMessages.length,
      ordersAnonymized,
      siteMembershipRemoved,
    },
    skipped: {
      paidRsvps: lookup.warnings.activePaidRsvps,
      paidAppointments: lookup.warnings.activePaidAppointments,
      paidPasses: lookup.warnings.activePaidPasses,
      retainedOrders: opts.anonymizeOrders ? 0 : lookup.data.orders.length,
      staffRolePreserved: Boolean(lookup.warnings.staffRole),
    },
  }

  const emailHash = (await sha256Hex(email)).slice(0, 16)
  await writeAuditLog(event, opts.actorUserId, {
    action: 'gdpr_erase',
    resource: 'data_subject',
    after: { emailHash, ...result.deleted, skipped: result.skipped },
  })

  return result
}

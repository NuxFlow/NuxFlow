import { useRuntimeConfig } from 'nitropack/runtime'
import { getFallbackEnv } from '../utils/cf-env'
import { useDb } from '../utils/db'
import { aiGenerationJobs, appointments, auditLogs, comments, contentPresence, contentRevisions, formSubmissions, galleryPicks, hostingSubscriptions, rateLimits, notifications, emailLog, emailMessages, crawlerHits, siteUsageDaily, siteInvitations, siteAuthCodes, siteSessions, oauthRequests, oauthTokens, siteSettings, pluginStorage, orders, chatConversations, consentLogs, eventRsvps, mailingListSubscribers, sessions, siteMoves, starterInstalls, verifications } from '@nuxflow/db/schema'
import { and, count, eq, inArray, lt, ne, notInArray, sql, isNotNull, isNull, or } from 'drizzle-orm'
import { chunk } from '../../shared/lib/array'
import { utcDayAgo } from '../utils/utc-day'
import { CHAT_RETENTION_DAYS } from '../utils/chatbot'
import { pruneNotFoundLogs } from '../utils/not-found-log'
import { PRIVACY_SETTINGS_KEY, parsePrivacySettings } from '../../shared/lib/privacy-settings'
import { storedFormFiles } from '../../shared/lib/form-files'
import { pruneRestoreStaging } from '../utils/restore-staging'

function changesCount(res: unknown): number {
  const r = res as { meta?: { changes?: number }; rowsAffected?: number }
  return Number(r.meta?.changes ?? r.rowsAffected ?? 0)
}

// Bounds how many overflowing content items get their excess revisions pruned in a
// single scheduled run. Each item needs its own `findMany` (Drizzle/D1 has no
// "top-N-per-group" query), so an unbounded `overflowItems` list means an unbounded
// number of D1 round trips — the same class of failure documented at length in
// d1-export.ts's module comment and CLAUDE.md's D1 section (D1's paid-plan cap is
// 1,000 queries per Worker invocation). Retention pruning is inherently
// re-triggerable — any item left over this run is still overflowing and gets caught
// on the next scheduled run — so an exhaustive single pass isn't required.
const MAX_OVERFLOW_ITEMS_PER_RUN = 100

// Caps how many DELETE statements go into a single db.batch() call. Revision rows are
// far smaller than a full content/media row, but an unbounded batch is still the same
// shape of risk d1-export.ts's history (see CLAUDE.md) warns against for any D1-facing
// batch — chunking keeps each round trip small and bounded regardless of how many
// items overflowed this run.
const DELETE_BATCH_CHUNK_SIZE = 50

export const pruneOldData = async () => {
  const db = useDb()
  const config = useRuntimeConfig()

  const auditLogRetentionDays = Math.max(1, Number(config.auditLogRetentionDays) || 90)
  const revisionRetentionCount = Math.max(1, Number(config.revisionRetentionCount) || 50)
  const autosaveRetentionCount = 5

  // --- Audit logs ---
  // Cutoff as SQLite-compatible datetime string (space separator, no trailing Z)
  const cutoffDate = new Date(Date.now() - auditLogRetentionDays * 86_400_000)
    .toISOString().replace('T', ' ').slice(0, 19)

  const prunedAuditLogs = changesCount(
    await db.delete(auditLogs).where(lt(auditLogs.createdAt, cutoffDate)),
  )

  // --- Content revisions ---
  // Keep up to `revisionRetentionCount` milestones (manual saves, publishes, checkpoints, restores)
  // AND up to `autosaveRetentionCount` autosaves per item — separately, so autosaves never push
  // out real milestones.
  const pruneRevisionKind = async (isAutosave: boolean, keepCount: number): Promise<number> => {
    const kindCond = isAutosave
      ? eq(contentRevisions.kind, 'autosave')
      : ne(contentRevisions.kind, 'autosave')

    const overflowItems = await db
      .select({ itemId: contentRevisions.itemId, total: count() })
      .from(contentRevisions)
      .where(kindCond)
      .groupBy(contentRevisions.itemId)
      .having(sql`count(*) > ${keepCount}`)
      .limit(MAX_OVERFLOW_ITEMS_PER_RUN)

    const keepLists = await Promise.all(overflowItems.map(({ itemId }) =>
      db.query.contentRevisions.findMany({
        where: and(eq(contentRevisions.itemId, itemId), kindCond),
        orderBy: (t, { desc }) => [desc(t.createdAt), desc(t.id)],
        limit: keepCount,
        columns: { id: true, createdAt: true },
      }),
    ))

    const deleteStatements = overflowItems
      .map(({ itemId }, i) => ({ itemId, keep: keepLists[i]! }))
      .filter(({ keep }) => keep.length > 0)
      .map(({ itemId, keep }) => {
        const cutoff = keep[keep.length - 1]!
        return db.delete(contentRevisions)
          .where(and(
            eq(contentRevisions.itemId, itemId),
            kindCond,
            or(
              lt(contentRevisions.createdAt, cutoff.createdAt),
              and(eq(contentRevisions.createdAt, cutoff.createdAt), lt(contentRevisions.id, cutoff.id)),
            ),
          ))
      })

    for (const batch of chunk(deleteStatements, DELETE_BATCH_CHUNK_SIZE)) {
      await db.batch(batch as [typeof deleteStatements[number], ...typeof deleteStatements])
    }

    return overflowItems.reduce((sum, { total }, i) => sum + (total - keepLists[i]!.length), 0)
  }

  const prunedRevisions = (await pruneRevisionKind(false, revisionRetentionCount))
    + (await pruneRevisionKind(true, autosaveRetentionCount))

  // --- Rate limit rows ---
  // The D1 fallback tier of rateLimit() upserts one row per distinct (keyPrefix, siteId,
  // ip) it ever sees — bounded by distinct keys, not request volume, but still unbounded
  // over a public site's life (bot/scraper traffic naturally rotates IPs). Nothing else
  // ever deletes an expired row, so this is the only cleanup path for this table.
  const nowIso = new Date().toISOString()
  const prunedRateLimits = changesCount(
    await db.delete(rateLimits).where(lt(rateLimits.resetAt, nowIso)),
  )

  // Editor presence (content-presence.ts): a row only means something for a minute; keep a
  // day so the table stays one row per person per item they've opened recently.
  const prunedPresence = changesCount(
    await db.delete(contentPresence).where(lt(contentPresence.seenAt, new Date(Date.now() - 86_400_000).toISOString())),
  )

  // --- Notifications ---
  // No retention policy existed for this table at all — every content-published/
  // payment-confirmed/etc. event inserts a permanent row with no expiry. Read
  // notifications are pruned quickly (their in-app purpose is done once seen); unread
  // ones get the same longer cutoff as audit logs as a hard cap so an inactive user
  // can't accumulate notifications forever.
  const notificationReadCutoff = new Date(Date.now() - 30 * 86_400_000)
    .toISOString().replace('T', ' ').slice(0, 19)
  const notificationHardCutoff = cutoffDate

  // security.new_sign_in and system.plan_usage/limit rows double as dedup ledgers, so
  // keep them past 30 days (until the hard audit cutoff) to avoid re-alerting on day 31.
  const notificationsWhere = or(
    and(
      isNotNull(notifications.readAt),
      lt(notifications.createdAt, notificationReadCutoff),
      notInArray(notifications.type, ['security.new_sign_in', 'system.plan_usage', 'system.plan_limit']),
    ),
    lt(notifications.createdAt, notificationHardCutoff),
  )
  const prunedNotifications = changesCount(
    await db.delete(notifications).where(notificationsWhere),
  )

  // --- Email send log --- same retention as audit logs.
  const prunedEmailLog = changesCount(
    await db.delete(emailLog).where(lt(emailLog.createdAt, cutoffDate)),
  )

  // --- Spam email --- 30 days in the Spam folder, then gone, R2 objects included.
  // Bounded per run like the revision pruning above; the remainder goes next run.
  const spamCutoff = notificationReadCutoff
  const spam = await db.query.emailMessages.findMany({
    where: and(eq(emailMessages.status, 'spam'), lt(emailMessages.createdAt, spamCutoff)),
    columns: { id: true, rawKey: true, attachments: true },
    limit: MAX_OVERFLOW_ITEMS_PER_RUN,
  })
  if (spam.length) {
    const bucket = getFallbackEnv()?.MEDIA_BUCKET
    const keys = spam.flatMap(m => [m.rawKey, ...(m.attachments ?? []).map(a => a.key)]).filter((k): k is string => !!k)
    if (bucket && keys.length) {
      // R2's bulk delete takes up to 1000 keys per call.
      for (const part of chunk(keys, 1000)) await bucket.delete(part).catch(err => console.error('[prune] Spam R2 delete failed:', err))
    }
    for (const ids of chunk(spam.map(m => m.id), DELETE_BATCH_CHUNK_SIZE)) {
      await db.delete(emailMessages).where(inArray(emailMessages.id, ids))
    }
  }

  // --- Crawler activity counters --- the SEO page shows at most 90 days.
  const crawlerCutoff = utcDayAgo(90)
  const prunedCrawlerHits = changesCount(
    await db.delete(crawlerHits).where(lt(crawlerHits.day, crawlerCutoff)),
  )

  // --- Usage counters --- kept a little over a year, so a month can be compared with the
  // same month last year.
  const usageCutoff = utcDayAgo(400)
  const prunedUsageRows = changesCount(
    await db.delete(siteUsageDaily).where(lt(siteUsageDaily.day, usageCutoff)),
  )

  // --- Expired sign-in state --- invitations nobody accepted, one-time sign-in codes that
  // were never exchanged (they live ~60s), and site sessions past their expiry. All are
  // already ignored once expired; this just stops them accumulating.
  // Connected apps' expired tokens and unanswered connect requests go the same way.
  const [invRes, codeRes, siteSessRes] = await Promise.all([
    db.delete(siteInvitations).where(lt(siteInvitations.expiresAt, nowIso)),
    db.delete(siteAuthCodes).where(lt(siteAuthCodes.expiresAt, nowIso)),
    db.delete(siteSessions).where(lt(siteSessions.expiresAt, nowIso)),
    db.delete(oauthTokens).where(lt(oauthTokens.expiresAt, nowIso)),
    db.delete(oauthRequests).where(lt(oauthRequests.expiresAt, nowIso)),
  ])
  const prunedInvitations = changesCount(invRes)
  const prunedSignInCodes = changesCount(codeRes)
  const prunedSiteSessions = changesCount(siteSessRes)

  // --- Expired plugin storage --- already invisible to plugins once past expiresAt
  // (plugin-api.ts filters them out); this frees the rows.
  const prunedPluginStorage = changesCount(
    await db.delete(pluginStorage).where(and(isNotNull(pluginStorage.expiresAt), lt(pluginStorage.expiresAt, sql`datetime('now')`))),
  )

  // --- AI generation jobs --- a job is driven one step at a time by the admin page (see
  // utils/site-generation.ts), so one whose tab was closed for good just stops. After a
  // week it's marked failed so the history doesn't show it as still running; finished
  // jobs go after 90 days. The drafts a job created are ordinary content and stay.
  const sqliteNow = (offsetDays: number) => new Date(Date.now() - offsetDays * 86_400_000).toISOString().replace('T', ' ').slice(0, 19)
  const abandonedAiJobs = changesCount(
    await db.update(aiGenerationJobs)
      .set({ status: 'failed', error: 'Abandoned before it finished — start a new generation.', lockedUntil: null })
      .where(and(inArray(aiGenerationJobs.status, ['planning', 'approved', 'generating']), lt(aiGenerationJobs.updatedAt, sqliteNow(7)))),
  )
  const prunedAiJobs = changesCount(
    await db.delete(aiGenerationJobs)
      .where(and(inArray(aiGenerationJobs.status, ['complete', 'failed']), lt(aiGenerationJobs.updatedAt, sqliteNow(90)))),
  )

  // Orders nobody paid for. A Stripe checkout lasts at most a day, so one still pending after
  // two never will be (its expiry webhook went missing). Unpaid ones are only clutter on the
  // Orders page after 90 days; paid orders are records of a sale and are always kept.
  const lapsedOrders = changesCount(
    await db.update(orders)
      .set({ status: 'expired', updatedAt: nowIso })
      // A shop order's stock is given back by the hold sweep (shop-holds), so it's left to that.
      .where(and(eq(orders.status, 'pending'), isNull(orders.holdExpiresAt), sql`datetime(${orders.createdAt}) < datetime(${sqliteNow(2)})`)),
  )
  const prunedUnpaidOrders = changesCount(
    await db.delete(orders)
      .where(and(inArray(orders.status, ['expired', 'cancelled']), sql`datetime(${orders.updatedAt}) < datetime(${sqliteNow(90)})`)),
  )

  // Website chat conversations (and their messages, by cascade) after CHAT_RETENTION_DAYS —
  // people's data, kept only as long as the chatbot's privacy wording says.
  const prunedChats = changesCount(
    await db.delete(chatConversations)
      .where(lt(chatConversations.lastMessageAt, sqliteNow(CHAT_RETENTION_DAYS))),
  )

  // Cookie consent records: kept 400 days — longer than any consent cookie lives (six months now,
  // a year before that), so a record can always show what a choice still in effect was.
  const prunedConsentLogs = changesCount(
    await db.delete(consentLogs)
      .where(lt(consentLogs.createdAt, sqliteNow(400))),
  )

  // --- Expired accounts state --- sign-in sessions (a site session cascades from its parent)
  // and email-verification / password-reset tokens past their expiry. Better Auth already
  // ignores them; this stops them piling up.
  const prunedSessions = changesCount(
    await db.delete(sessions).where(sql`datetime(${sessions.expiresAt}) < datetime('now')`),
  )
  const prunedVerifications = changesCount(
    await db.delete(verifications).where(sql`datetime(${verifications.expiresAt}) < datetime('now')`),
  )

  // --- Requests nobody confirmed --- people's names and addresses, kept only while they
  // might still press the emailed link: an RSVP left pending a week, an appointment never
  // confirmed (or a card checkout never finished, its hold long gone) after a week, and a
  // mailing-list signup left unconfirmed for 30 days. Confirmed and cancelled ones stay:
  // they're the organiser's records.
  const prunedPendingRsvps = changesCount(
    await db.delete(eventRsvps)
      .where(and(eq(eventRsvps.status, 'pending'), sql`datetime(${eventRsvps.createdAt}) < datetime(${sqliteNow(7)})`)),
  )
  const prunedPendingAppointments = changesCount(
    await db.delete(appointments)
      .where(and(
        inArray(appointments.status, ['draft', 'pending', 'held']),
        sql`datetime(${appointments.createdAt}) < datetime(${sqliteNow(7)})`,
        or(isNull(appointments.holdExpiresAt), sql`datetime(${appointments.holdExpiresAt}) < datetime(${sqliteNow(1)})`),
      )),
  )
  // Intake answers held on a booking that never went through (booking-intake.ts): cancelled,
  // or its date has passed while still pending, on a waitlist or unpaid. Health and waiver
  // answers aren't kept for a booking that doesn't exist.
  const clearedHeldIntake = changesCount(
    await db.update(eventRsvps).set({ intake: null })
      .where(and(isNotNull(eventRsvps.intake), or(eq(eventRsvps.status, 'cancelled'), sql`datetime(${eventRsvps.startsAt}) < datetime('now')`))),
  ) + changesCount(
    await db.update(appointments).set({ intake: null })
      .where(and(isNotNull(appointments.intake), or(eq(appointments.status, 'cancelled'), sql`datetime(${appointments.startsAt}) < datetime('now')`))),
  )
  const prunedPendingSignups = changesCount(
    await db.delete(mailingListSubscribers)
      .where(and(eq(mailingListSubscribers.status, 'pending'), sql`datetime(${mailingListSubscribers.createdAt}) < datetime(${sqliteNow(30)})`)),
  )

  // --- Finished jobs --- starter installs and site moves are only history once done.
  // A failed site move waits for someone to press Cancel, so it's left alone.
  const prunedStarterInstalls = changesCount(
    await db.delete(starterInstalls)
      .where(and(inArray(starterInstalls.status, ['done', 'failed', 'cancelled']), sql`datetime(${starterInstalls.updatedAt}) < datetime(${sqliteNow(30)})`)),
  )
  const prunedSiteMoves = changesCount(
    await db.delete(siteMoves)
      .where(and(inArray(siteMoves.phase, ['done', 'cancelled']), sql`datetime(${siteMoves.updatedAt}) < datetime(${sqliteNow(90)})`)),
  )

  const prunedNotFoundLogs = await pruneNotFoundLogs(db)
  // Backup uploads a Worker that died mid-restore didn't get to delete.
  const prunedRestoreUploads = await pruneRestoreStaging(getFallbackEnv()?.MEDIA_BUCKET as R2Bucket | undefined)
    .catch((err: unknown) => { console.error('[prune] Restore staging cleanup failed:', err); return 0 })

  // --- Spam form submissions & spam/trash comments (30 days) ---
  const bucket = getFallbackEnv()?.MEDIA_BUCKET
  const spamForms = await db.select({
    id: formSubmissions.id,
    data: formSubmissions.data,
  }).from(formSubmissions)
    .where(and(eq(formSubmissions.status, 'spam'), lt(formSubmissions.createdAt, spamCutoff)))
    .limit(MAX_OVERFLOW_ITEMS_PER_RUN)

  if (spamForms.length) {
    if (bucket) {
      const keys = spamForms.flatMap(s => Object.values(s.data ?? {}).flatMap(v => storedFormFiles(v).map(f => f.key))).filter(Boolean)
      for (const part of chunk(keys, 1000)) {
        await bucket.delete(part).catch(err => console.error('[prune] Spam form R2 delete failed:', err))
      }
    }
    for (const ids of chunk(spamForms.map(s => s.id), DELETE_BATCH_CHUNK_SIZE)) {
      await db.delete(formSubmissions).where(inArray(formSubmissions.id, ids))
    }
  }
  const prunedSpamFormSubmissions = spamForms.length

  const prunedSpamComments = changesCount(
    await db.delete(comments)
      .where(and(inArray(comments.status, ['spam', 'trash']), lt(comments.createdAt, spamCutoff))),
  )

  // --- Per-site configurable retention windows (Settings → Privacy & GDPR) ---
  const privacyRows = await db.select({ siteId: siteSettings.siteId, value: siteSettings.value })
    .from(siteSettings)
    .where(eq(siteSettings.key, PRIVACY_SETTINGS_KEY))

  let prunedRetainedFormSubmissions = 0
  let prunedRetainedBookings = 0
  let prunedRetainedGalleryPicks = 0

  for (const row of privacyRows) {
    const priv = parsePrivacySettings(row.value)

    if (priv.formSubmissionRetentionDays >= 30) {
      const formCutoff = sqliteNow(priv.formSubmissionRetentionDays)
      const oldForms = await db.select({ id: formSubmissions.id, data: formSubmissions.data })
        .from(formSubmissions)
        .where(and(eq(formSubmissions.siteId, row.siteId), lt(formSubmissions.createdAt, formCutoff)))
        .limit(MAX_OVERFLOW_ITEMS_PER_RUN)
      if (oldForms.length) {
        if (bucket) {
          const keys = oldForms.flatMap(s => Object.values(s.data ?? {}).flatMap(v => storedFormFiles(v).map(f => f.key))).filter(Boolean)
          for (const part of chunk(keys, 1000)) {
            await bucket.delete(part).catch(err => console.error('[prune] Retained form R2 delete failed:', err))
          }
        }
        for (const ids of chunk(oldForms.map(s => s.id), DELETE_BATCH_CHUNK_SIZE)) {
          await db.delete(formSubmissions).where(and(eq(formSubmissions.siteId, row.siteId), inArray(formSubmissions.id, ids)))
        }
        prunedRetainedFormSubmissions += oldForms.length
      }
    }

    if (priv.pastBookingRetentionDays >= 30) {
      const bookingCutoff = sqliteNow(priv.pastBookingRetentionDays)
      const bookingCutoffIso = new Date(Date.now() - priv.pastBookingRetentionDays * 86_400_000).toISOString()
      prunedRetainedBookings += changesCount(
        await db.delete(appointments).where(and(
          eq(appointments.siteId, row.siteId),
          inArray(appointments.status, ['confirmed', 'cancelled']),
          lt(appointments.endsAt, bookingCutoffIso),
        )),
      )
      prunedRetainedBookings += changesCount(
        await db.delete(eventRsvps).where(and(
          eq(eventRsvps.siteId, row.siteId),
          inArray(eventRsvps.status, ['confirmed', 'cancelled']),
          or(
            and(isNotNull(eventRsvps.startsAt), lt(eventRsvps.startsAt, bookingCutoffIso)),
            and(isNull(eventRsvps.startsAt), sql`datetime(${eventRsvps.createdAt}) < datetime(${bookingCutoff})`),
          ),
        )),
      )
    }

    if (priv.galleryPickRetentionDays >= 30) {
      const pickCutoffIso = new Date(Date.now() - priv.galleryPickRetentionDays * 86_400_000).toISOString()
      prunedRetainedGalleryPicks += changesCount(
        await db.delete(galleryPicks).where(and(
          eq(galleryPicks.siteId, row.siteId),
          lt(galleryPicks.updatedAt, pickCutoffIso),
        )),
      )
    }
  }

  // --- Abandoned hosting checkouts (older than 30 days with no site) ---
  const abandonedCutoff = new Date(Date.now() - 30 * 86_400_000).toISOString().replace('T', ' ').slice(0, 19)
  const prunedAbandonedCheckouts = changesCount(
    await db.delete(hostingSubscriptions).where(and(
      isNull(hostingSubscriptions.hostedSiteId),
      inArray(hostingSubscriptions.status, ['checkout', 'incomplete_expired']),
      lt(hostingSubscriptions.createdAt, abandonedCutoff),
    )),
  )

  return {
    prunedPresence,
    prunedSessions,
    prunedAbandonedCheckouts,
    prunedVerifications,
    prunedPendingRsvps,
    prunedPendingAppointments,
    prunedPendingSignups,
    clearedHeldIntake,
    prunedStarterInstalls,
    prunedSiteMoves,
    prunedConsentLogs,
    prunedChats,
    lapsedOrders,
    prunedUnpaidOrders,
    prunedAuditLogs,
    prunedRevisions,
    prunedRateLimits,
    prunedNotifications,
    prunedEmailLog,
    prunedSpamEmail: spam.length,
    prunedCrawlerHits,
    prunedUsageRows,
    abandonedAiJobs,
    prunedAiJobs,
    prunedInvitations,
    prunedSignInCodes,
    prunedSiteSessions,
    prunedPluginStorage,
    prunedNotFoundLogs,
    prunedRestoreUploads,
    prunedSpamFormSubmissions,
    prunedSpamComments,
    prunedRetainedFormSubmissions,
    prunedRetainedBookings,
    prunedRetainedGalleryPicks,
  }
}

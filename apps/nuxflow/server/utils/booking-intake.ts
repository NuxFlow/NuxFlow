import type { H3Event } from 'h3'
import { and, eq, isNotNull } from 'drizzle-orm'
import { ulid } from 'ulid'
import { appointments, contentItems, eventRsvps, forms } from '@nuxflow/db/schema'
import type { HeldIntake } from '@nuxflow/db/schema'
import { useDb } from './db'
import type { Db } from './db'
import { waitUntil } from './cf-env'
import { publicFormField, saveFormSubmission } from './form-submission'
import type { PublicIntakeForm } from '../../shared/lib/form-types'

/**
 * An event's intake form: a Form Builder form (a health waiver, a questionnaire) a visitor
 * fills in on the event page before their booking goes through. Chosen per event in the
 * editor and kept in the event's `settings.intakeFormId`; a translated event uses its
 * original's, like its booking list. The answers are saved as an ordinary submission of that
 * form, so they land in its inbox, notify and reach plugins like any other.
 *
 * Only once the booking is confirmed: until then they're held on the booking row (`intake`),
 * so a checkout never finished, a confirm link never pressed, or someone already booked
 * trying again leaves nothing in the form's inbox. `announceBooking()`/`announceAppointment()`
 * run on every confirm path and call `releaseHeldIntake()`.
 */

export const INTAKE_SETTING = 'intakeFormId'

type FormRow = typeof forms.$inferSelect

/** The event's intake form, when it has one that's active. */
export async function getIntakeForm(db: Db, siteId: string, itemId: string): Promise<FormRow | null> {
  const item = await db.query.contentItems.findFirst({
    where: and(eq(contentItems.id, itemId), eq(contentItems.siteId, siteId)),
    columns: { settings: true },
  })
  const formId = (item?.settings as Record<string, unknown> | null)?.[INTAKE_SETTING]
  if (typeof formId !== 'string' || !formId) return null
  const form = await db.query.forms.findFirst({ where: and(eq(forms.id, formId), eq(forms.siteId, siteId)) })
  return form?.status === 'active' ? form : null
}

/**
 * The questions asked on the event page. File uploads aren't offered there (a booking is a
 * plain JSON request, and a waiver doesn't need them), so file fields are left out — and
 * so never required.
 */
export function intakeFields(form: FormRow) {
  return form.fields.filter(f => f.type !== 'file')
}

export function publicIntakeForm(form: FormRow): PublicIntakeForm {
  return { name: form.name, fields: intakeFields(form).map(publicFormField) }
}

/** The answers to keep on the booking until it's confirmed. */
export function holdIntake(form: FormRow, data: Record<string, unknown>, ip?: string | null, userId?: string | null): HeldIntake {
  return { formId: form.id, data, ip: ip ?? null, userId: userId ?? null }
}

/**
 * Saves a confirmed booking's held answers as a submission of their form, once: whoever
 * clears the column (a conditional update) saves them, so two confirm paths can't both.
 * (SQLite's RETURNING gives the value after the update, so the answers are read first.)
 */
export async function saveHeldIntake(event: H3Event, kind: 'rsvp' | 'appointment', siteId: string, id: string): Promise<void> {
  const db = useDb(event)
  const found = kind === 'rsvp'
    ? await db.query.eventRsvps.findFirst({ where: and(eq(eventRsvps.id, id), eq(eventRsvps.siteId, siteId)), columns: { intake: true } })
    : await db.query.appointments.findFirst({ where: and(eq(appointments.id, id), eq(appointments.siteId, siteId)), columns: { intake: true } })
  const held = found?.intake
  if (!held) return
  const claimed = kind === 'rsvp'
    ? await db.update(eventRsvps).set({ intake: null })
        .where(and(eq(eventRsvps.id, id), eq(eventRsvps.siteId, siteId), isNotNull(eventRsvps.intake)))
        .returning({ id: eventRsvps.id })
    : await db.update(appointments).set({ intake: null })
        .where(and(eq(appointments.id, id), eq(appointments.siteId, siteId), isNotNull(appointments.intake)))
        .returning({ id: appointments.id })
  if (!claimed.length) return
  const form = await db.query.forms.findFirst({ where: and(eq(forms.id, held.formId), eq(forms.siteId, siteId)) })
  if (!form) return
  await saveFormSubmission(event, form, { id: ulid(), data: held.data, ip: held.ip ?? null, userId: held.userId ?? null })
}

/** Runs `saveHeldIntake()` after the response; never fails the booking. */
export function releaseHeldIntake(event: H3Event, kind: 'rsvp' | 'appointment', siteId: string, id: string): void {
  waitUntil(event, saveHeldIntake(event, kind, siteId, id).catch((err) => {
    console.error('[booking-intake] Saving intake answers failed:', err)
  }))
}

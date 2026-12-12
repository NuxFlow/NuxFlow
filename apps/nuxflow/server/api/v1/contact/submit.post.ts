import { defineEventHandler, getHeader } from 'h3'
import { z } from 'zod'
import { forms, formSubmissions } from '@nuxflow/db/schema'
import type { FormField } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'
import { useDb } from '../../../utils/db'
import { passesSiteTurnstile } from '../../../utils/turnstile'
import { rateLimit } from '../../../utils/rate-limit'
import { sendTemplatedEmail } from '../../../utils/email-template'
import { resolveBooleanSetting } from '../../../utils/settings'
import { created } from '../../../utils/response'
import { notifySiteRole, sendNotification, siteNotificationEmail } from '../../../utils/notify'
import { dispatchPluginHook } from '../../../utils/plugin-hooks'
import { waitUntil } from '../../../utils/cf-env'
import { moderateText } from '../../../utils/moderation'
import { requireSiteId } from '../../../utils/site-context'
import { getClientIp } from '../../../utils/client-ip'

const CONTACT_SLUG = 'contact'

const CONTACT_FIELDS: FormField[] = [
  { id: 'name',    type: 'text',     label: 'Name',    name: 'name',    required: true },
  { id: 'email',   type: 'email',    label: 'Email',   name: 'email',   required: true },
  { id: 'subject', type: 'text',     label: 'Subject', name: 'subject', required: false },
  { id: 'message', type: 'textarea', label: 'Message', name: 'message', required: true },
]

const bodySchema = z.object({
  name: z.string().min(1).max(200),
  email: z.email(),
  subject: z.string().max(300).optional(),
  message: z.string().min(1).max(5000),
  turnstileToken: z.string().optional(),
})

async function getOrCreateContactForm(db: ReturnType<typeof useDb>, siteId: string): Promise<string> {
  const existing = await db.query.forms.findFirst({
    where: and(eq(forms.siteId, siteId), eq(forms.slug, CONTACT_SLUG)),
    columns: { id: true },
  })
  if (existing) return existing.id

  const id = ulid()
  await db.insert(forms).values({
    id,
    siteId,
    name: 'Contact Form',
    slug: CONTACT_SLUG,
    fields: CONTACT_FIELDS,
    status: 'active',
  })
  return id
}

export default defineEventHandler(async (event) => {
  await rateLimit(event, { limit: 5, windowMs: 60_000, keyPrefix: 'contact-submit' })

  const siteId = requireSiteId(event)
  // A signed-in visitor gets a "message received" push (below); anyone else is anonymous.
  const submitterUserId = (await getAuthSession(event).catch(() => null))?.user.id ?? null
  const body = await parseBody(event, bodySchema)

  const ip = getClientIp(event) ?? undefined
  const valid = await passesSiteTurnstile(event, body.turnstileToken)
  if (!valid) throw validationError('Spam check failed')

  const db = useDb(event)
  const formId = await getOrCreateContactForm(db, siteId)
  const submissionId = ulid()

  await db.insert(formSubmissions).values({
    id: submissionId,
    formId,
    siteId,
    // Signed-in members' messages show up in their account data export and erasure.
    userId: submitterUserId,
    data: {
      name: body.name,
      email: body.email,
      subject: body.subject ?? '',
      message: body.message,
    },
    ipAddress: ip ?? null,
    userAgent: getHeader(event, 'user-agent') ?? null,
    status: 'new',
  })

  // Best-effort AI spam check, same reasoning as forms/[formIdentifier]/submit.post.ts.
  waitUntil(event, (async () => {
    const result = await moderateText(event, `${body.subject ?? ''}\n${body.message}`)
    if (result?.flagged) {
      await db.update(formSubmissions).set({ status: 'spam' }).where(and(eq(formSubmissions.id, submissionId), eq(formSubmissions.siteId, siteId)))
      return
    }
    await dispatchPluginHook(event, siteId, 'form.submitted', {
      submissionId, formId, formSlug: 'contact', formName: 'Contact', data: { name: body.name, email: body.email, subject: body.subject ?? '', message: body.message },
    })
    await notifySiteRole(event, {
      siteId,
      minRole: 'editor',
      type: 'form.submission',
      title: 'New contact message',
      body: `${body.name} sent a message${body.subject ? `: ${body.subject}` : ''}.`,
      pushUrl: `/admin/forms/${formId}/submissions`,
      actionLabel: 'Read it',
    }).catch(err => console.error('[contact] Team notification failed:', err))
    // Only mail that isn't spam reaches the team.
    try {
      const notifyEmail = await siteNotificationEmail(event, siteId)
      if (!notifyEmail) {
        throw new Error('No notification email address is configured, and no admin users were found to use as a fallback.')
      }

      await sendTemplatedEmail(event, {
        to: notifyEmail,
        replyTo: body.email,
        subject: `New contact: ${body.subject || body.name}`,
        category: 'form_notification',
        template: {
          heading: 'New contact form message',
          paragraphs: [
            `From: ${body.name} <${body.email}>`,
            `Subject: ${body.subject ?? '(none)'}`,
            body.message,
          ],
          footnote: 'Reply to this email to answer the sender directly.',
        },
      })
    } catch (err: unknown) {
      console.error('Failed to send contact notification email:', err)
      // We intentionally don't throw an error here because the submission
      // was successfully saved to the database. We just log the failure.
    }
  })().catch(err => console.error('[contact] Post-submission processing failed:', err)))

  // Push confirmation to the logged-in member who submitted
  if (submitterUserId) {
    if (await resolveBooleanSetting(event, 'push.events.form_submission')) {
      waitUntil(event, sendNotification({
        siteId,
        userId: submitterUserId,
        type: 'form_submission',
        title: 'Message received',
        body: 'Thanks for your message. We\'ll be in touch soon.',
      }, event).catch(err => console.error('[notify] Form submission notification failed:', err)))
    }
  }

  return created(event, { success: true })
})

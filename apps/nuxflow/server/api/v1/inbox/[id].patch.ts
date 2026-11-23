import { z } from 'zod'
import { useDb } from '../../../utils/db'
import { scopedById } from '../../../utils/db-helpers'
import { requireRole } from '../../../utils/permissions'
import { parseBody } from '../../../utils/validate'
import { getEmailMessageOrThrow } from '../../../utils/inbox'
import { writeAuditLog } from '../../../utils/audit'
import { emailMessages } from '@nuxflow/db/schema'
import { requireSiteId } from '../../../utils/site-context'

const bodySchema = z.object({
  status: z.enum(['new', 'read', 'archived', 'spam']).optional(),
  // The AI's sorting can be corrected by hand.
  category: z.enum(['lead', 'support', 'spam', 'other']).optional(),
}).refine(b => b.status || b.category, 'Nothing to change')

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'editor')
  const db = useDb(event)
  const siteId = requireSiteId(event)
  const id = getRouterParam(event, 'id')!
  const body = await parseBody(event, bodySchema)

  const message = await getEmailMessageOrThrow(db, siteId, id)
  const status = body.status ?? message.status
  // Status and category move together: "Not spam" out of the Spam folder takes the spam
  // label off too (it used to stay), and marking something spam labels it spam.
  let category = body.category ?? message.category
  if (!body.category) {
    if (status === 'spam') category = 'spam'
    else if (message.status === 'spam' && category === 'spam') category = 'other'
  }
  await db.update(emailMessages).set({ status, category }).where(scopedById(emailMessages.id, id, emailMessages.siteId, siteId))
  await writeAuditLog(event, userId, {
    action: 'update',
    resource: 'email_message',
    resourceId: id,
    before: { status: message.status, category: message.category },
    after: { status, category },
  })
  return { id, status, category }
})

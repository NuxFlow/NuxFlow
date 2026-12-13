import { defineEventHandler } from 'h3'
import { z } from 'zod'
import { requireRole } from '../../../utils/permissions'
import { writeAuditLog } from '../../../utils/audit'
import { addSubscribersByHand, MAX_MANUAL_SUBSCRIBERS } from '../../../utils/mailing-list'
import { useDb } from '../../../utils/db'
import { users } from '@nuxflow/db/schema'
import { eq } from 'drizzle-orm'

// Admin → Mailing list → Add people: one address, or a list imported from another provider
// (QA GAP-014). `consent` is the admin's statement that these people agreed to hear from the
// site; without it nothing is added. See addSubscribersByHand() for what is and isn't added.
const bodySchema = z.object({
  subscribers: z.array(z.object({
    email: z.string().max(320),
    name: z.string().max(200).nullish(),
  })).min(1).max(MAX_MANUAL_SUBSCRIBERS),
  consent: z.literal(true, { message: 'Confirm these people agreed to get emails from you' }),
  source: z.enum(['admin', 'import']).default('admin'),
})

export default defineEventHandler(async (event) => {
  const { userId } = await requireRole(event, 'admin')
  const body = await parseBody(event, bodySchema)
  const db = useDb(event)
  const me = await db.query.users.findFirst({ where: eq(users.id, userId), columns: { name: true, email: true } })

  const result = await addSubscribersByHand(event, body.subscribers, {
    source: body.source,
    addedBy: me?.name || me?.email || 'an admin',
  })
  await writeAuditLog(event, userId, {
    action: 'create',
    resource: 'mailing_list_subscriber',
    resourceId: result.ids.length === 1 ? result.ids[0]! : `${result.added} added`,
    after: { source: body.source, added: result.added, alreadyListed: result.alreadyListed, invalid: result.invalid },
  })
  return { added: result.added, alreadyListed: result.alreadyListed, invalid: result.invalid }
})

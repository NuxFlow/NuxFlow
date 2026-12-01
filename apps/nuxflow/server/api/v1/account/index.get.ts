import { defineEventHandler } from 'h3'
import { eq } from 'drizzle-orm'
import { users } from '@nuxflow/db/schema'
import { useDb } from '../../../utils/db'

/** The signed-in person's own profile, for editing on /account (see index.patch.ts). */
export default defineEventHandler(async (event) => {
  const { user } = await requireSession(event)
  const row = await useDb(event).query.users.findFirst({
    where: eq(users.id, user.id),
    columns: { name: true, email: true, emailVerified: true, image: true, phone: true, bio: true, website: true },
  })
  if (!row) throw notFound('Account not found')
  return { profile: row }
})

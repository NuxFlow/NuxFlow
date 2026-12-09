import { defineEventHandler, setHeader } from 'h3'
import { and, asc, eq } from 'drizzle-orm'
import { classPasses } from '@nuxflow/db/schema'
import { useReplicaDb } from '../../../utils/db'
import { requireSiteId } from '../../../utils/site-context'
import { bookingPaymentsReady, passOnlyFor, termNamesById } from '../../../utils/class-passes'
import type { PublicClassPass } from '../../../../shared/lib/membership-types'

// The passes on sale. Whether they can be bought is live, so this isn't edge-cached.
export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'private, no-store')
  const siteId = requireSiteId(event)
  const db = useReplicaDb(event)
  const [rows, canBuy] = await Promise.all([
    db.query.classPasses.findMany({
      where: and(eq(classPasses.siteId, siteId), eq(classPasses.isActive, true)),
      orderBy: [asc(classPasses.price)],
      columns: { id: true, name: true, description: true, credits: true, price: true, currency: true, validDays: true, introOnly: true, allowedTermIds: true },
    }),
    bookingPaymentsReady(event),
  ])
  const names = await termNamesById(db, siteId, rows.flatMap(p => p.allowedTermIds ?? []))
  const passes: PublicClassPass[] = rows.map(({ allowedTermIds, ...p }) => ({ ...p, onlyFor: passOnlyFor(allowedTermIds, names) }))
  return { passes, canBuy }
})

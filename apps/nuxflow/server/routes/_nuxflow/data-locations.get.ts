import { defineEventHandler, setHeader } from 'h3'
import { requireSuperAdmin } from '../../utils/permissions'
import { dataLocations } from '../../utils/pools'

// Where this Worker and each pool store their data, for the EU tags across Super Admin
// (useDataLocations()). Its own address so the pages' data isn't held up by it, and not
// under /api: one more typed route address tips `nuxt typecheck` into TS2589.
export default defineEventHandler(async (event) => {
  await requireSuperAdmin(event)
  setHeader(event, 'Cache-Control', 'private, no-store')
  return await dataLocations(event)
})

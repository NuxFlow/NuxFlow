import { defineEventHandler, setHeader } from 'h3'
import { requireRole } from '../../utils/permissions'
import { useDb } from '../../utils/db'
import { requireSiteId } from '../../utils/site-context'
import { listEventResources } from '../../utils/event-resources'

// Admin → Teachers and rooms, and the teacher/room pickers in the event editor (authors
// write events too). Not under /api: one more typed API route address tips
// `nuxt typecheck` into TS2589, and non-/api routes aren't typed.
export default defineEventHandler(async (event) => {
  await requireRole(event, 'author')
  setHeader(event, 'Cache-Control', 'private, no-store')
  return { resources: await listEventResources(useDb(event), requireSiteId(event)) }
})

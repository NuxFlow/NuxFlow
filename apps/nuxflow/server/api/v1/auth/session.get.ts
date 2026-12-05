import { defineEventHandler } from 'h3'
import { touchSiteActivity } from '../../../utils/site-activity'
// Narrow SSR-hydration bridge for app/middleware/session.global.ts. Deliberately
// outside /api/auth/** so server/middleware/04.auth-override.ts never intercepts
// it — this returns a small { user } contract we control, backed by the same
// getAuthSession(event) every other server route already uses, rather than
// round-tripping through Better Auth's own HTTP handler for a same-process call.
export default defineEventHandler(async (event) => {
  const session = await getAuthSession(event)
  // Every signed-in page load passes here, members' included: "Last active" on Admin →
  // Users. Changes nothing for someone with no role on this site.
  if (session?.user && event.context.siteId) touchSiteActivity(event, session.user.id, event.context.siteId)
  return { user: session?.user ?? null }
})

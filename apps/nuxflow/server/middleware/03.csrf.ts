import { defineEventHandler, getRequestURL } from 'h3'
import { isCrossOriginUnsafeRequest } from '../utils/csrf'

// Runs for every /api/** route, including /api/auth (Better Auth has its own origin
// check there too — this is just the same rule applied consistently). See csrf.ts for
// the reasoning; numbered to run early, before any handler can act on the request.
export default defineEventHandler((event) => {
  if (!getRequestURL(event).pathname.startsWith('/api/')) return
  if (isCrossOriginUnsafeRequest(event)) {
    throw forbidden('Cross-origin request blocked')
  }
})

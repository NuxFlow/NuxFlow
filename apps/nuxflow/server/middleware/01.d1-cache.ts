import { defineEventHandler } from 'h3'
import { warmD1Binding } from '../utils/db'

// Populate the module-level D1 singleton on every request, including auth routes
// that multi-site.ts skips. This ensures better-auth.ts can access D1 via useDb()
// before the auth instance is created and cached, without paying Drizzle setup on
// requests that short-circuit (e.g. page-cache HITs).
export default defineEventHandler((event) => {
  warmD1Binding(event)
})

import { defineEventHandler, setResponseHeader } from 'h3'
import { z } from 'zod'
import { oauthConsentInfo } from '../../../utils/oauth/flow'
import type { OAuthConsentInfo } from '../../../../shared/lib/oauth'

// What the Allow page (/authorize-app) shows: the app, the site, and what it asks for.
// On the accounts domain under central sign-in, on the site itself otherwise.
const querySchema = z.object({ request: z.string().min(10).max(80), site: z.string().max(64).optional() })

export default defineEventHandler(async (event): Promise<OAuthConsentInfo> => {
  setResponseHeader(event, 'Cache-Control', 'no-store')
  const session = await getAuthSession(event)
  if (!session) unauthorized('Sign in first')
  const query = await parseQuery(event, querySchema)
  return oauthConsentInfo(event, { requestId: query.request, site: query.site }, session.user)
})

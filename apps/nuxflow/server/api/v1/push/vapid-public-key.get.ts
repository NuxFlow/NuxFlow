import { defineEventHandler, setHeader } from 'h3'
import { resolveStringSetting } from '../../../utils/settings'
import { withEdgeCache } from '../../../utils/edge-cache'

export default defineEventHandler(async (event) => {
  setHeader(event, 'Cache-Control', 'public, max-age=300, stale-while-revalidate=3600')
  return withEdgeCache(event, 300, async () => {
    const publicKey = await resolveStringSetting(event, 'push.vapid_public_key')
    return { publicKey: publicKey || null }
  })
})

import { defineEventHandler, setHeader } from 'h3'
import { useReplicaDb } from '../utils/db'
import { getSeoSettings } from '../utils/seo'

/**
 * IndexNow key verification file (the `keyLocation` submitted by utils/indexnow.ts):
 * search engines fetch it to confirm a submission really came from this host. Serves the
 * site's key only while IndexNow is enabled for it. The key is not a secret — proving
 * control of the host is exactly what publishing it here does.
 */
export default defineEventHandler(async (event) => {
  const siteId = event.context.siteId
  if (!siteId) throw notFound()

  const seo = await getSeoSettings(useReplicaDb(event), siteId)
  if (!seo.indexnowEnabled || !seo.indexnowKey) throw notFound()

  setHeader(event, 'Content-Type', 'text/plain; charset=UTF-8')
  setHeader(event, 'Cache-Control', 'public, max-age=300')
  return seo.indexnowKey
})

import { defineTask } from 'nitropack/runtime'
import { emptyExpiredTrash } from '../scheduled/empty-trash'
import type { ScheduledCloudflareContext } from '../scheduled/publish-scheduled'
import { getCloudflareContext } from '../utils/cf-env'

export default defineTask({
  meta: {
    name: 'empty-trash',
    description: 'Delete content that has been in the Trash for more than 30 days',
  },
  async run(event) {
    // See publish-scheduled.ts: the production cron runner gives no per-task attribution.
    try {
      const cloudflare = getCloudflareContext(event) as ScheduledCloudflareContext | undefined
      return { result: await emptyExpiredTrash(cloudflare) }
    }
    catch (err) {
      console.error('[empty-trash] task failed:', err)
      throw err
    }
  },
})

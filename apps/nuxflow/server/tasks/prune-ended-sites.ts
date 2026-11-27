import { defineTask } from 'nitropack/runtime'
import { pruneEndedSites } from '../scheduled/prune-ended-sites'

export default defineTask({
  meta: {
    name: 'prune-ended-sites',
    description: 'Delete ended hosted customer sites past the operator retention window',
  },
  async run() {
    // See publish-scheduled.ts for why this try/catch exists: Cloudflare's production
    // cron runner gives no per-task error isolation or attribution on its own.
    try {
      const result = await pruneEndedSites()
      return { result }
    } catch (err) {
      console.error('[prune-ended-sites] task failed:', err)
      throw err
    }
  },
})

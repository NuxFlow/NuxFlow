import { defineTask } from 'nitropack/runtime'
import { runScheduledBackups } from '../scheduled/scheduled-backups'

export default defineTask({
  meta: {
    name: 'scheduled-backups',
    description: 'Create automatic scheduled backups in R2 for sites with backup schedules enabled',
  },
  async run() {
    try {
      const result = await runScheduledBackups()
      return { result }
    }
    catch (err) {
      console.error('[scheduled-backups] task failed:', err)
      throw err
    }
  },
})

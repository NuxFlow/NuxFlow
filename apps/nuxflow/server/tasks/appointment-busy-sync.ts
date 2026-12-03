import { defineTask } from 'nitropack/runtime'
import { syncAppointmentBusyCalendars } from '../scheduled/appointment-busy-sync'
import type { ScheduledCloudflareContext } from '../scheduled/publish-scheduled'

export default defineTask({
  meta: {
    name: 'appointment-busy-sync',
    description: 'Refresh the busy times from each practitioner\'s linked calendar, so they block appointment times',
  },
  async run(event) {
    try {
      const cloudflare = (event?.context as { cloudflare?: ScheduledCloudflareContext } | undefined)?.cloudflare
      return { result: await syncAppointmentBusyCalendars(cloudflare) }
    }
    catch (err) {
      console.error('[appointment-busy-sync] task failed:', err)
      throw err
    }
  },
})

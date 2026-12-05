import { defineTask } from 'nitropack/runtime'
import { checkOutboundLinks } from '../scheduled/outbound-link-check'

export default defineTask({
  meta: {
    name: 'outbound-link-check',
    description: 'Check links from published pages to other websites, for SEO → Audit',
  },
  async run() {
    try {
      return { result: await checkOutboundLinks() }
    }
    catch (err) {
      console.error('[outbound-link-check] task failed:', err)
      throw err
    }
  },
})

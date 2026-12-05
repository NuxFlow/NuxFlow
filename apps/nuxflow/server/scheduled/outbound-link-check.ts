import { checkDueOutboundLinks } from '../utils/outbound-links'

/** Hourly: checks links from published pages to other websites (server/utils/outbound-links.ts). */
export async function checkOutboundLinks() {
  return checkDueOutboundLinks()
}

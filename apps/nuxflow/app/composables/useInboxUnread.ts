/**
 * Shared unread inbox count for the admin sidebar badge and Admin → Inbox.
 * Fetched once on client mount for editors+ and kept in sync whenever the Inbox page
 * loads or mutates messages.
 */
export function useInboxUnreadState() {
  return useState<number>('inbox:unread', () => 0)
}

export function setInboxUnread(count: number) {
  useInboxUnreadState().value = Math.max(0, count)
}

export async function fetchInboxUnread(): Promise<number> {
  const state = useInboxUnreadState()
  try {
    const url: string = '/api/v1/inbox'
    const res = await $fetch<{ unread: number }>(url, { query: { mode: 'unread' } })
    state.value = Math.max(0, res.unread ?? 0)
  }
  catch {
    // Non-critical badge: leave current count if the request fails.
  }
  return state.value
}

import type { AccountMembership } from '#shared/lib/membership-types'

/**
 * Joining a membership tier, shared by the Memberships block and the paywall (QA BUG-035):
 * - signed out, the visitor goes through registration and comes back with `?join=<tier>`,
 *   which starts that tier's checkout by itself (they used to land back on the paywall and
 *   have to press Subscribe again);
 * - a checkout comes back with `?subscribed=1` (a free tier too, straight away), which
 *   says the membership is active (the page used to reload silently);
 * - `current` is the signed-in person's tier id, so the block can mark "Your plan".
 * Call `onJoinReady(start)` once per component; the first to see `?join=` handles it.
 */
export function useMembershipJoin() {
  const { loggedIn } = useUserSession()
  const toast = useToast()
  const handled = useState('membership-join:handled', () => false)
  const current = useState<string | null>('membership-join:current', () => null)

  function withoutParams(href: string, ...names: string[]): string {
    const url = new URL(href)
    for (const n of names) url.searchParams.delete(n)
    return url.toString()
  }

  /** Where to send a signed-out visitor so they come back and join `tierId`. */
  function registerUrl(tierId: string): string {
    const back = new URL(withoutParams(window.location.href, 'join', 'subscribed'))
    back.searchParams.set('join', tierId)
    return `/register?redirect=${encodeURIComponent(back.pathname + back.search)}`
  }

  function onJoinReady(start: (tierId: string) => unknown) {
    onMounted(async () => {
      if (handled.value) return
      const url = new URL(window.location.href)
      const join = url.searchParams.get('join')
      const subscribed = url.searchParams.get('subscribed') === '1'
      if (!join && !subscribed) return
      handled.value = true
      history.replaceState(history.state, '', withoutParams(window.location.href, 'join', 'subscribed'))
      if (subscribed) toast.add({ title: 'Your membership is active', description: 'Welcome! Members-only pages are open to you now.', color: 'success' })
      else if (join && loggedIn.value) await start(join)
    })
  }

  /** The signed-in person's current tier (client only; null when none). */
  async function loadCurrent() {
    if (!import.meta.client || !loggedIn.value) return
    try {
      const res = await $fetch<AccountMembership>('/api/v1/account/subscription')
      const s = res.subscription
      current.value = s && (s.status === 'active' || s.status === 'trialing') ? (res.tier?.id ?? null) : null
    }
    catch {
      current.value = null
    }
  }

  return { registerUrl, onJoinReady, loadCurrent, current }
}

import type { Ref } from 'vue'
import { menuForVisitor, menuNeedsMembership, type MenuItem } from '#shared/lib/menu-types'
import type { AccountMembership } from '#shared/lib/membership-types'

// A stored date: ISO 8601, or D1's `datetime('now')` form (UTC, no zone).
function storedTime(value: string): number {
  return Date.parse(/T.*(?:Z|[+-]\d\d:?\d\d)$/.test(value) ? value : `${value.replace(' ', 'T')}Z`)
}

/**
 * A public menu's items as this visitor should see them (items limited to signed-in, signed-out
 * or member visitors). Pages are cached for everyone, so this is decided only after mount: the
 * server render and the first browser render show just the items for everyone.
 */
export function useMenuForVisitor(items: Ref<MenuItem[]>) {
  const { loggedIn } = useUserSession()
  const member = useMenuMembershipState()
  const mounted = ref(false)
  onMounted(() => { mounted.value = true })

  // Membership is looked up once per visit, and only for a signed-in visitor whose menu
  // has a members-only item.
  let asking = false
  watch([mounted, loggedIn, items], async () => {
    if (!loggedIn.value) { member.value = null; return }
    if (!mounted.value || member.value !== null || asking || !menuNeedsMembership(items.value)) return
    asking = true
    try {
      const res = await $fetch<AccountMembership>('/api/v1/account/subscription')
      const sub = res.subscription
      member.value = Boolean(sub && (sub.status === 'active' || sub.status === 'trialing')
        && (!sub.currentPeriodEnd || storedTime(sub.currentPeriodEnd) > Date.now()))
    } catch {
      member.value = false
    } finally {
      asking = false
    }
  }, { immediate: true })

  return computed(() => menuForVisitor(items.value, mounted.value ? { signedIn: loggedIn.value, member: member.value === true } : null))
}

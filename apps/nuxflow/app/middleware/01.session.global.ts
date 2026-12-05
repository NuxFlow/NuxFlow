import type { SessionUser } from '~/composables/useAuth'

// Seeds the reactive auth:user state exactly once per app lifetime (SSR render,
// or first client boot) via the useState null-sentinel pattern already used by
// 00.setup-guard.global.ts in this same directory. Runs before page-scoped
// middleware (app/middleware/auth.ts), so loggedIn.value there never observes
// the `undefined` sentinel.
export default defineNuxtRouteMiddleware(async (to) => {
  if (to.path.startsWith('/api')) return

  const user = useSessionUserState()
  if (user.value === undefined) {
    const cookieHeader = import.meta.server ? (useRequestHeaders(['cookie']).cookie ?? '') : ''
    const hasSessionCookie = !import.meta.server || cookieHeader.includes('nuxflow_site') || cookieHeader.includes('better-auth.session_token')
    if (!hasSessionCookie) {
      user.value = null
    } else {
      try {
        // 'cookie' is required here — unlike 00.setup-guard.global.ts's fetch (which
        // doesn't need the session cookie), omitting it would make every SSR
        // render silently resolve as logged-out while still looking correct via
        // client-side navigation alone.
        const res = await $fetch<{ user: SessionUser | null }>('/api/v1/auth/session', {
          headers: useRequestHeaders(['cookie', 'host']),
        })
        user.value = res.user
      } catch {
        user.value = null
      }
    }
  }

  // Bounce an already-authenticated visitor away from the sign-in/sign-up
  // pages. Deliberately scoped to just these two — /setup and
  // /reset-password/forgot-password have legitimate authenticated use cases
  // (secondary-site setup, changing a password while signed in).
  // On the accounts origin the sign-in pages continue to `next` themselves (a signed-in
  // visitor there is usually on their way to a site, not to an admin on that host).
  // `/login?reauth=1` is the exception: signing in again to confirm it's you
  // (useAccounts().reauthUrl()).
  // So is a "confirm your email" link that belongs to another account than the one signed
  // in (server/utils/verify-email-gate.ts): they sign in as that account here.
  const reauth = to.path === '/login' && (to.query.reauth === '1' || to.query.confirmEmail === 'other')
  if (user.value && !reauth && (to.path === '/login' || to.path === '/register') && !useAccounts().isAccountsHost) {
    return navigateTo(typeof to.query.redirect === 'string' ? safeNextPath(to.query.redirect, '/account') : '/admin')
  }
})

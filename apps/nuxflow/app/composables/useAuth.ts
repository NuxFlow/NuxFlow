export interface SessionUser {
  id: string
  name: string
  email: string
  emailVerified: boolean
  image?: string | null
}

// The single raw, settable source of truth — seeded by
// app/middleware/01.session.global.ts. useUserSession() below exposes a read-only
// view of it; useSignIn()/signOut() write to it directly so a client-side
// navigateTo() afterward reflects the change immediately, without waiting for
// (or relying on) a fresh SSR render re-running the middleware's fetch branch.
export function useSessionUserState() {
  return useState<SessionUser | null | undefined>('auth:user', () => undefined)
}

export function useAuthClient() {
  return useNuxtApp().$authClient
}

export function useUserSession() {
  const user = useSessionUserState()
  const loggedIn = computed(() => !!user.value)

  async function fetchSession() {
    const res = await $fetch<{ user: SessionUser | null }>('/api/v1/auth/session')
    user.value = res.user
  }

  // Resolved here, not inside signOut(): composables need the Nuxt context, which an
  // event handler calling signOut() later may no longer have.
  const { onSiteDomain } = useAccounts()

  async function signOut() {
    // On a site's own domain (central sign-in) this ends the accounts sign-in as well, so
    // every site is signed out (see server/api/v1/auth/sign-out.post.ts).
    if (onSiteDomain) await $fetch('/api/v1/auth/sign-out', { method: 'POST' })
    else await useAuthClient().signOut()
    user.value = null
    useAdminAccessState().value = undefined
  }

  /** Signs out, then leaves for the sign-in page (or the home page under central sign-in, where a site has none). */
  async function signOutAndLeave() {
    await signOut()
    await navigateTo(onSiteDomain ? '/' : '/login')
  }

  return {
    user: computed(() => user.value ?? null),
    loggedIn,
    signOut,
    signOutAndLeave,
    fetchSession,
  }
}

// type: 'social' triggers a full browser redirect and never resolves normally —
// callers that use it never check .error afterward, matching that behavior.
export function useSignIn(type: 'email' | 'social' | 'passkey') {
  const client = useAuthClient()
  const error = ref<{ message?: string } | undefined>()
  // Set when the password was right but the account also needs its authenticator code.
  const needsTwoFactor = ref(false)

  async function execute(args?: Record<string, unknown>) {
    error.value = undefined
    needsTwoFactor.value = false
    // Each sign-in method's response shape differs (social redirects with no
    // `user`; email/passkey return one on success) — narrow at the point of
    // use rather than forcing all three into one manufactured result type.
    const res = type === 'email'
      ? await client.signIn.email(args as Parameters<typeof client.signIn.email>[0])
      : type === 'social'
        ? await client.signIn.social(args as Parameters<typeof client.signIn.social>[0])
        : await client.signIn.passkey(args as Parameters<typeof client.signIn.passkey>[0])

    if (res.error) {
      error.value = res.error
      return
    }
    const data = res.data as { user?: SessionUser; twoFactorRedirect?: boolean } | null | undefined
    if (data?.twoFactorRedirect) {
      needsTwoFactor.value = true
      return
    }
    if (data?.user) {
      useSessionUserState().value = data.user
    }
  }

  return { execute, error, needsTwoFactor }
}

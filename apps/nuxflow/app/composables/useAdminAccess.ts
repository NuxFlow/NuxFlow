import type { Role } from '~/utils/admin-nav'
import type { SiteFeatures } from '#shared/lib/site-features'

export interface AdminAccess {
  role: Role | null
  isSuperAdmin: boolean
  /** True when an operator is currently impersonating this site's admin. */
  impersonating?: boolean
  impersonatingUserEmail?: string | null
  /** True when the site requires 2FA or a passkey for staff and the user hasn't set one up yet. */
  requiresTwoFactorSetup?: boolean
  /** Super Admin → Platform's "run as a hosting platform" switch. */
  hostingPlatform?: boolean
  /** The site's shop is on (Admin → Shop) — shows Products. */
  shop?: boolean
  /** May open Admin → Orders (admins, or editors when the shop lets them). */
  orders?: boolean
  /** The public demo deployment — some features are switched off. */
  demo?: boolean
  /** Whether AI features are enabled and have a configured provider on this site. */
  ai?: { available: boolean; provider?: string; reason?: 'disabled' | 'demo' | 'unconfigured' }
  /** Optional admin feature modules toggled on/off (plan ∩ Admin → Features). */
  features?: SiteFeatures
  /** Optional admin feature modules allowed by the site's hosting plan (`null` = all). */
  planFeatures?: SiteFeatures | null
}

// Same useState null-sentinel pattern as 01.session.global.ts's auth:user — fetched once
// per app lifetime (SSR render or first client boot) and shared between AdminSidebar.vue
// (nav filtering) and 02.admin-role-guard.global.ts (route gating) so navigating around
// the admin doesn't refetch /api/v1/users/me on every single page.
export function useAdminAccessState() {
  return useState<AdminAccess | null | undefined>('admin:access', () => undefined)
}

export async function fetchAdminAccess(): Promise<AdminAccess | null> {
  const state = useAdminAccessState()
  if (state.value !== undefined) return state.value ?? null

  // Sidebar.vue and 02.admin-role-guard.global.ts can both call this concurrently on
  // first admin navigation, both seeing state.value === undefined before either $fetch
  // resolves — cache the in-flight PROMISE (not just the eventual value) so they share
  // one request instead of firing two. Stashed on the current nuxtApp instance rather
  // than a plain module-level variable: Nuxt creates a fresh nuxtApp per SSR request (a
  // module-level variable would leak between concurrent requests sharing the same
  // server process/isolate), and rather than useState(), since useState's value gets
  // serialized into the SSR payload and a Promise isn't serializable.
  const nuxtApp = useNuxtApp() as ReturnType<typeof useNuxtApp> & { _adminAccessPromise?: Promise<AdminAccess | null> }
  if (!nuxtApp._adminAccessPromise) {
    nuxtApp._adminAccessPromise = (async () => {
      try {
        state.value = await $fetch<AdminAccess>('/api/v1/users/me', {
          headers: import.meta.server ? useRequestHeaders(['cookie', 'host']) : undefined,
        })
      } catch {
        state.value = null
      } finally {
        nuxtApp._adminAccessPromise = undefined
      }
      return state.value ?? null
    })()
  }
  return nuxtApp._adminAccessPromise
}

const AI_PROVIDER_LABELS: Record<string, string> = {
  'workers-ai': 'Workers AI',
  'openai': 'OpenAI',
  'anthropic': 'Anthropic',
  'gemini': 'Google Gemini',
  'deepseek': 'DeepSeek',
  'ollama': 'Ollama',
}

/** Reactive AI availability for the admin editor, derived from cached AdminAccess. */
export function useAiStatus() {
  const state = useAdminAccessState()
  if (state.value === undefined && import.meta.client) void fetchAdminAccess()
  const available = computed(() => state.value?.ai?.available ?? true)
  const provider = computed(() => state.value?.ai?.provider ?? null)
  const providerLabel = computed(() => (provider.value ? (AI_PROVIDER_LABELS[provider.value] ?? provider.value) : null))
  const reason = computed(() => state.value?.ai?.reason ?? null)
  const message = computed(() => {
    if (reason.value === 'disabled') return 'AI is turned off for this site. An admin can re-enable it in Settings → AI.'
    if (reason.value === 'demo') return 'AI features are turned off in the public demo.'
    if (reason.value === 'unconfigured') return 'No AI provider is configured. Add an API key in Settings → AI.'
    return ''
  })
  return { available, provider, providerLabel, reason, message }
}

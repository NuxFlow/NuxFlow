export const ADMIN_PRIMARY_PRESETS = [
  { value: 'indigo', label: 'Indigo', swatch: '#6366f1' },
  { value: 'emerald', label: 'Emerald', swatch: '#10b981' },
  { value: 'blue', label: 'Blue', swatch: '#3b82f6' },
  { value: 'violet', label: 'Violet', swatch: '#8b5cf6' },
  { value: 'teal', label: 'Teal', swatch: '#14b8a6' },
  { value: 'amber', label: 'Amber', swatch: '#f59e0b' },
  { value: 'rose', label: 'Rose', swatch: '#f43f5e' },
  { value: 'slate', label: 'Graphite', swatch: '#475569' },
] as const

export const ADMIN_NEUTRAL_PRESETS = [
  { value: 'zinc', label: 'Zinc', swatch: '#71717a' },
  { value: 'slate', label: 'Slate', swatch: '#64748b' },
  { value: 'stone', label: 'Stone', swatch: '#78716c' },
] as const

export type AdminPrimaryColor = (typeof ADMIN_PRIMARY_PRESETS)[number]['value']
export type AdminNeutralColor = (typeof ADMIN_NEUTRAL_PRESETS)[number]['value']

const VALID_PRIMARIES = new Set<string>(ADMIN_PRIMARY_PRESETS.map(p => p.value))
const VALID_NEUTRALS = new Set<string>(ADMIN_NEUTRAL_PRESETS.map(p => p.value))

export const DEFAULT_ADMIN_PRIMARY: AdminPrimaryColor = 'indigo'
export const DEFAULT_ADMIN_NEUTRAL: AdminNeutralColor = 'zinc'

const COOKIE_OPTS = {
  maxAge: 60 * 60 * 24 * 365,
  sameSite: 'lax' as const,
  path: '/',
}

/**
 * Per-user Admin appearance preferences (accent color + neutral surface tone).
 * Persisted in SSR-readable cookies so the first server render matches the client
 * with zero theme flash. Completely independent of the public site's theme.
 *
 * The cookies have no `default`: useCookie() writes a default out as a real cookie, and the
 * admin-theme plugin runs on every page, so every public visitor used to be given both. They
 * exist only once someone picks a colour here; Reset removes them again.
 */
export function useAdminTheme() {
  const appConfig = useAppConfig()
  const primaryCookie = useCookie<string | null>('nuxflow-admin-primary', COOKIE_OPTS)
  const neutralCookie = useCookie<string | null>('nuxflow-admin-neutral', COOKIE_OPTS)

  const primary = computed<AdminPrimaryColor>({
    get: () => (VALID_PRIMARIES.has(primaryCookie.value ?? '') ? (primaryCookie.value as AdminPrimaryColor) : DEFAULT_ADMIN_PRIMARY),
    set: (val) => {
      if (!VALID_PRIMARIES.has(val)) return
      primaryCookie.value = val
      appConfig.ui.colors.primary = val
    },
  })

  const neutral = computed<AdminNeutralColor>({
    get: () => (VALID_NEUTRALS.has(neutralCookie.value ?? '') ? (neutralCookie.value as AdminNeutralColor) : DEFAULT_ADMIN_NEUTRAL),
    set: (val) => {
      if (!VALID_NEUTRALS.has(val)) return
      neutralCookie.value = val
      appConfig.ui.colors.neutral = val
    },
  })

  function apply() {
    appConfig.ui.colors.primary = primary.value
    appConfig.ui.colors.neutral = neutral.value
  }

  function reset() {
    primaryCookie.value = null
    neutralCookie.value = null
    apply()
  }

  return {
    primary,
    neutral,
    apply,
    reset,
    primaryPresets: ADMIN_PRIMARY_PRESETS,
    neutralPresets: ADMIN_NEUTRAL_PRESETS,
  }
}

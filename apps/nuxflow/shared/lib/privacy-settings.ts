// Settings → Privacy & GDPR: data controller contact details, font privacy proxy, and
// optional per-site retention windows. Stored as one JSON value under `privacy.settings`.
// Import-free: used by both server and client code.

export const PRIVACY_SETTINGS_KEY = 'privacy.settings'

export interface PrivacySettings {
  controllerName: string
  controllerAddress: string
  dpoName: string
  dpoEmail: string
  /** Serve Google Fonts through /_nuxflow/fonts.css so visitor IPs aren't sent to Google. */
  proxyGoogleFonts: boolean
  /** Days to keep form submissions before nightly pruning (0 = keep until deleted). */
  formSubmissionRetentionDays: number
  /** Days to keep past confirmed/cancelled appointments & RSVPs (0 = keep until deleted). */
  pastBookingRetentionDays: number
  /** Days to keep client gallery picks (0 = keep until deleted). */
  galleryPickRetentionDays: number
}

export const DEFAULT_PRIVACY_SETTINGS: PrivacySettings = {
  controllerName: '',
  controllerAddress: '',
  dpoName: '',
  dpoEmail: '',
  proxyGoogleFonts: true,
  formSubmissionRetentionDays: 0,
  pastBookingRetentionDays: 0,
  galleryPickRetentionDays: 0,
}

export const PRIVACY_LIMITS = {
  controllerName: 200,
  controllerAddress: 500,
  dpoName: 200,
  dpoEmail: 254,
  minRetentionDays: 30,
  maxRetentionDays: 3650,
} as const

function str(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function retentionDays(value: unknown): number {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return 0
  const int = Math.round(n)
  return Math.min(PRIVACY_LIMITS.maxRetentionDays, Math.max(PRIVACY_LIMITS.minRetentionDays, int))
}

export function parsePrivacySettings(value: unknown): PrivacySettings {
  const v = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
  return {
    controllerName: str(v.controllerName, PRIVACY_LIMITS.controllerName),
    controllerAddress: str(v.controllerAddress, PRIVACY_LIMITS.controllerAddress),
    dpoName: str(v.dpoName, PRIVACY_LIMITS.dpoName),
    dpoEmail: str(v.dpoEmail, PRIVACY_LIMITS.dpoEmail),
    proxyGoogleFonts: typeof v.proxyGoogleFonts === 'boolean' ? v.proxyGoogleFonts : DEFAULT_PRIVACY_SETTINGS.proxyGoogleFonts,
    formSubmissionRetentionDays: retentionDays(v.formSubmissionRetentionDays),
    pastBookingRetentionDays: retentionDays(v.pastBookingRetentionDays),
    galleryPickRetentionDays: retentionDays(v.galleryPickRetentionDays),
  }
}

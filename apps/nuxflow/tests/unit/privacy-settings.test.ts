import { describe, it, expect } from 'vitest'
import { DEFAULT_PRIVACY_SETTINGS, parsePrivacySettings } from '../../shared/lib/privacy-settings'

describe('parsePrivacySettings', () => {
  it('returns defaults for missing or invalid input', () => {
    expect(parsePrivacySettings(undefined)).toEqual(DEFAULT_PRIVACY_SETTINGS)
    expect(parsePrivacySettings(null)).toEqual(DEFAULT_PRIVACY_SETTINGS)
    expect(parsePrivacySettings({ proxyGoogleFonts: 'yes', formSubmissionRetentionDays: -5 })).toEqual(DEFAULT_PRIVACY_SETTINGS)
  })

  it('clamps non-zero retention windows between 30 and 3650 days', () => {
    const s = parsePrivacySettings({
      controllerName: '  Acme Corp  ',
      dpoEmail: 'privacy@acme.test',
      proxyGoogleFonts: false,
      formSubmissionRetentionDays: 10,
      pastBookingRetentionDays: 5000,
      galleryPickRetentionDays: 90,
    })
    expect(s.controllerName).toBe('Acme Corp')
    expect(s.dpoEmail).toBe('privacy@acme.test')
    expect(s.proxyGoogleFonts).toBe(false)
    expect(s.formSubmissionRetentionDays).toBe(30)
    expect(s.pastBookingRetentionDays).toBe(3650)
    expect(s.galleryPickRetentionDays).toBe(90)
  })
})

import { describe, it, expect } from 'vitest'
import { accentOr, onAccentOr, THEME_ACCENT, THEME_ON_ACCENT } from '../../../../packages/canvas/src/utils/theme-colors'

describe('block colours left blank follow the site accent', () => {
  it('uses the accent (and readable text on it) for a blank colour', () => {
    expect(accentOr('')).toBe(THEME_ACCENT)
    expect(accentOr(undefined)).toBe(THEME_ACCENT)
    expect(onAccentOr('  ')).toBe(THEME_ON_ACCENT)
  })

  it('keeps a colour someone chose', () => {
    expect(accentOr('#ff0000')).toBe('#ff0000')
    expect(onAccentOr('#fff')).toBe('#fff')
  })
})

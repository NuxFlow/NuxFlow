/**
 * Settings → Appearance → Show footer: where NuxFlow's own footer appears.
 * - `always`: every public page (the default).
 * - `auto`: only pages without a Canvas Footer block, so posts and listings keep one.
 * - `never`: nowhere.
 */
export const FOOTER_MODE_KEY = 'frontend.footer_mode'

export type FooterMode = 'always' | 'auto' | 'never'

export const FOOTER_MODES: { value: FooterMode, label: string }[] = [
  { value: 'always', label: 'On every page' },
  { value: 'auto', label: 'Only on pages without a Footer block' },
  { value: 'never', label: 'Never' },
]

export function parseFooterMode(value: unknown): FooterMode {
  return value === 'auto' || value === 'never' ? value : 'always'
}

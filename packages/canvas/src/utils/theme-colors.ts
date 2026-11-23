// The site's accent colour, for blocks whose colour fields are left blank ("use the theme").
// --ui-color-primary-500 is Nuxt UI's primary, which the site's accent setting and the
// Visual Customizer both set; --nuxflow-on-primary is the readable text colour on it.

export const THEME_ACCENT = 'var(--ui-color-primary-500)'
export const THEME_ON_ACCENT = 'var(--nuxflow-on-primary, #0f172a)'

/** A colour field's value, or the site's accent when it's blank. */
export function accentOr(value: string | null | undefined): string {
  return value && value.trim() ? value : THEME_ACCENT
}

/** A colour field's value, or the readable text colour on the accent when it's blank. */
export function onAccentOr(value: string | null | undefined): string {
  return value && value.trim() ? value : THEME_ON_ACCENT
}

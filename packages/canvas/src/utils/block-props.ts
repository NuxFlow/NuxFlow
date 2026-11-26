/**
 * Block settings are stored under their field `key` (see definitions.ts) and passed to
 * the block component with `v-bind`. Vue reserves `style` and `class` for the element's
 * own inline style/class, so a field with one of those keys never reaches the component
 * as a prop — it becomes an attribute on the root element instead. That silently broke
 * the Features and Testimonial blocks' "Style" option (card / plain / large): the saved
 * value was ignored and the component's default always won.
 *
 * Renaming at render time keeps stored content unchanged (existing pages keep their
 * `style` key) while components receive `blockStyle` / `blockClass`. Used by both
 * renderers: the public NuxBlockResolved.vue and the editor's CanvasBlock.vue.
 */
const RESERVED_PROP_NAMES: Record<string, string> = {
  style: 'blockStyle',
  class: 'blockClass',
}

/** The prop every block can carry: an anchor name, so `/page#pricing` jumps to the block. */
export const BLOCK_ANCHOR_PROP = 'anchor'

/** Universal per-device visibility flags every Canvas block can carry. */
export const BLOCK_HIDE_MOBILE_PROP = 'hideOnMobile'
export const BLOCK_HIDE_TABLET_PROP = 'hideOnTablet'
export const BLOCK_HIDE_DESKTOP_PROP = 'hideOnDesktop'

const UNIVERSAL_INTERNAL_PROPS = new Set([
  BLOCK_ANCHOR_PROP,
  BLOCK_HIDE_MOBILE_PROP,
  BLOCK_HIDE_TABLET_PROP,
  BLOCK_HIDE_DESKTOP_PROP,
])

/** An anchor as stored: lower-case letters, digits and dashes, up to 60 characters; '' for none. */
export function normalizeBlockAnchor(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.trim().toLowerCase().replace(/^#/, '').replace(/[^a-z0-9-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-|-$/g, '').slice(0, 60)
}

/**
 * Responsive Tailwind classes that hide a block on the chosen screen sizes on public pages:
 * - Mobile: < 768px (`max-md:hidden`)
 * - Tablet: 768px–1023px (`md:max-lg:hidden`)
 * - Desktop: >= 1024px (`lg:hidden`)
 */
export function blockVisibilityClasses(props: Record<string, unknown> | null | undefined): string[] {
  if (!props) return []
  const classes: string[] = []
  if (props[BLOCK_HIDE_MOBILE_PROP] === true) classes.push('max-md:hidden')
  if (props[BLOCK_HIDE_TABLET_PROP] === true) classes.push('md:max-lg:hidden')
  if (props[BLOCK_HIDE_DESKTOP_PROP] === true) classes.push('lg:hidden')
  return classes
}

/** Human-readable device names this block is hidden on (for the editor badge). */
export function hiddenDeviceLabels(props: Record<string, unknown> | null | undefined): string[] {
  if (!props) return []
  const labels: string[] = []
  if (props[BLOCK_HIDE_MOBILE_PROP] === true) labels.push('mobile')
  if (props[BLOCK_HIDE_TABLET_PROP] === true) labels.push('tablet')
  if (props[BLOCK_HIDE_DESKTOP_PROP] === true) labels.push('desktop')
  return labels
}

/**
 * Resolves a Columns block's desktop `grid-template-columns` value for a given column count
 * and layout preset. Returns `undefined` when using equal-width default grid classes.
 */
export function columnTemplateFor(columns: string | undefined, layout: string | undefined): string | undefined {
  if (!layout || layout === 'equal') return undefined
  if (columns === '2' || !columns) {
    const map: Record<string, string> = {
      '2-1': '2fr 1fr',
      '1-2': '1fr 2fr',
      '3-1': '3fr 1fr',
      '1-3': '1fr 3fr',
      '3-2': '3fr 2fr',
      '2-3': '2fr 3fr',
    }
    return map[layout]
  }
  if (columns === '3') {
    const map: Record<string, string> = {
      '2-1-1': '2fr 1fr 1fr',
      '1-2-1': '1fr 2fr 1fr',
      '1-1-2': '1fr 1fr 2fr',
    }
    return map[layout]
  }
  return undefined
}

export function toComponentProps(props: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!props) return {}
  // Own-property checks: `k in obj` would also match inherited names like `constructor`.
  const rename = (k: string) => (Object.hasOwn(RESERVED_PROP_NAMES, k) ? RESERVED_PROP_NAMES[k]! : k)
  // The anchor becomes the block's root element `id` (a fallthrough attribute).
  const anchor = Object.hasOwn(props, BLOCK_ANCHOR_PROP) ? normalizeBlockAnchor(props[BLOCK_ANCHOR_PROP]) : ''
  const needsWork = anchor
    || Object.keys(props).some(k => UNIVERSAL_INTERNAL_PROPS.has(k) || Object.hasOwn(RESERVED_PROP_NAMES, k))
  if (!needsWork) return props
  const out = Object.fromEntries(
    Object.entries(props)
      .filter(([k]) => !UNIVERSAL_INTERNAL_PROPS.has(k))
      .map(([k, v]) => [rename(k), v]),
  )
  if (anchor) out.id = anchor
  return out
}

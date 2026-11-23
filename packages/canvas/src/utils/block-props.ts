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

/** An anchor as stored: lower-case letters, digits and dashes, up to 60 characters; '' for none. */
export function normalizeBlockAnchor(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.trim().toLowerCase().replace(/^#/, '').replace(/[^a-z0-9-]+/g, '-').replace(/-{2,}/g, '-').replace(/^-|-$/g, '').slice(0, 60)
}

export function toComponentProps(props: Record<string, unknown> | null | undefined): Record<string, unknown> {
  if (!props) return {}
  // Own-property checks: `k in obj` would also match inherited names like `constructor`.
  const rename = (k: string) => (Object.hasOwn(RESERVED_PROP_NAMES, k) ? RESERVED_PROP_NAMES[k]! : k)
  // The anchor becomes the block's root element `id` (a fallthrough attribute).
  const anchor = Object.hasOwn(props, BLOCK_ANCHOR_PROP) ? normalizeBlockAnchor(props[BLOCK_ANCHOR_PROP]) : ''
  const needsWork = anchor || Object.hasOwn(props, BLOCK_ANCHOR_PROP) || Object.keys(props).some(k => Object.hasOwn(RESERVED_PROP_NAMES, k))
  if (!needsWork) return props
  const out = Object.fromEntries(Object.entries(props).filter(([k]) => k !== BLOCK_ANCHOR_PROP).map(([k, v]) => [rename(k), v]))
  if (anchor) out.id = anchor
  return out
}

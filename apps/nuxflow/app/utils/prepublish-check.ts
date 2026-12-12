/**
 * What's worth a second look before a page goes live (content-editor audit F5). Warnings
 * only: the editor lists them and the person can publish anyway.
 */
import { eachBlock } from '@nuxflow/canvas/tree'
import type { CustomFieldDef } from '#shared/lib/custom-fields'

/** The parts of a block definition this check reads (`@nuxflow/canvas`'s FieldSchema). */
export interface CheckedField {
  key: string
  type: string
  altKey?: string
}

export interface PrePublishInput {
  content: unknown
  seoDescription: string
  excerpt: string
  ogImage: string
  fieldDefs: CustomFieldDef[]
  fields: Record<string, unknown>
  /** A Canvas block's fields, by block type (getBlockDefinition in the app). */
  blockFields: (type: string) => CheckedField[] | undefined
  /** A product's variant prices in minor units (null for anything that isn't a product). */
  variantPrices?: number[] | null
}

function isBlank(value: unknown): boolean {
  if (value === null || value === undefined) return true
  if (typeof value === 'string') return value.trim() === ''
  if (Array.isArray(value)) return value.length === 0
  return false
}

function imageUrl(value: unknown): string {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && typeof (value as { url?: unknown }).url === 'string') return (value as { url: string }).url
  return ''
}

function isCanvas(content: unknown): boolean {
  return (content as { type?: string } | null)?.type === 'canvas'
}

function isEmptyBody(content: unknown): boolean {
  if (!content || typeof content !== 'object') return true
  const c = content as { type?: string; blocks?: unknown[]; content?: { type?: string; content?: unknown[] }[] }
  if (c.type === 'canvas') return !c.blocks?.length
  return !c.content?.length || c.content.every(n => n.type === 'paragraph' && !n.content?.length)
}

/** Images on the page with no alt text (writing editor nodes and Canvas image fields). */
export function imagesWithoutAlt(content: unknown, blockFields: PrePublishInput['blockFields']): number {
  let missing = 0
  if (isCanvas(content)) {
    eachBlock(content, (block) => {
      const props = block.props ?? {}
      for (const field of (block.type ? blockFields(block.type) : undefined) ?? []) {
        if (field.type === 'image' && field.altKey && imageUrl(props[field.key]) && isBlank(props[field.altKey])) missing++
        if (field.type === 'images') {
          let list: unknown = props[field.key]
          if (typeof list === 'string') {
            try { list = JSON.parse(list) }
            catch { list = [] }
          }
          if (Array.isArray(list)) {
            for (const img of list) {
              if (imageUrl(img) && isBlank((img as { alt?: unknown }).alt)) missing++
            }
          }
        }
      }
    })
    return missing
  }
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object') return
    const n = node as { type?: string; attrs?: { src?: unknown; alt?: unknown }; content?: unknown[] }
    if (n.type === 'image' && typeof n.attrs?.src === 'string' && n.attrs.src && isBlank(n.attrs.alt)) missing++
    if (Array.isArray(n.content)) n.content.forEach(walk)
  }
  walk(content)
  return missing
}

/** Plain-English findings, in the order they're shown; empty when nothing stands out. */
export function prePublishProblems(input: PrePublishInput): string[] {
  const problems: string[] = []
  if (isEmptyBody(input.content)) problems.push('The page has no content yet.')
  const missingAlt = imagesWithoutAlt(input.content, input.blockFields)
  if (missingAlt === 1) problems.push('1 image has no alt text (a description for people who can\'t see it, and for search engines).')
  else if (missingAlt > 1) problems.push(`${missingAlt} images have no alt text (a description for people who can't see them, and for search engines).`)
  if (isBlank(input.seoDescription) && isBlank(input.excerpt)) problems.push('There\'s no search description (SEO) or excerpt, so search engines pick their own text.')
  if (!isCanvas(input.content) && isBlank(input.ogImage)) problems.push('There\'s no featured image, so lists and social media shares have no picture.')
  // A £0 price sells it for nothing (QA GAP-015); usually a price not filled in yet.
  const free = (input.variantPrices ?? []).filter(p => p === 0).length
  if (free && free === input.variantPrices!.length) problems.push('The price is 0, so it will be free to buy.')
  else if (free) problems.push(`${free} ${free === 1 ? 'option has' : 'options have'} a price of 0, so ${free === 1 ? 'it' : 'they'} will be free to buy.`)
  for (const def of input.fieldDefs) {
    if (def.required && isBlank(input.fields[def.key])) problems.push(`"${def.label}" is required and empty.`)
  }
  return problems
}

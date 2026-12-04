// What GET /api/v1/content-types sends (server/api/v1/content-types/index.get.ts): every
// content type with its custom fields. Read by Admin → Content types, the editor, the
// content list, and the type pickers in SEO, Podcast and Taxonomies. Import-free.
import type { CustomFieldDef } from './custom-fields'

export interface ContentTypeInfo {
  id: string
  slug: string
  name: string
  singularName: string
  isBuiltIn: boolean
  /** Items of this type can take comments (each item can still switch them off). */
  hasComments: boolean
  /** Custom fields (Admin → Content types). */
  fields: CustomFieldDef[]
  /** Which editor a new item of this type opens in (`startEditorFor()`). */
  startEditor: StartEditor
  itemCount: number
}

/** The two editors: Canvas (blocks) or the writing editor. */
export type StartEditor = 'canvas' | 'text'
export const START_EDITORS: readonly StartEditor[] = ['canvas', 'text']

/**
 * Which editor a new item of a type starts in: the type's own choice (`schema.startEditor`,
 * Admin → Content types), else Canvas for pages and the writing editor for everything else.
 * An item can still be switched in the editor while it's empty.
 */
export function startEditorFor(slug: string, schema: unknown): StartEditor {
  const stored = schema && typeof schema === 'object' ? (schema as { startEditor?: unknown }).startEditor : undefined
  if (stored === 'canvas' || stored === 'text') return stored
  return slug === 'page' ? 'canvas' : 'text'
}

export interface ContentTypesResponse {
  types: ContentTypeInfo[]
}

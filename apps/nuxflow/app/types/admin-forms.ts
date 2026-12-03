// Shapes shared between an admin page and the component it hands a form or item to (a type
// can't be imported from a .vue file without the bundler loading the component).
import type { GenerationJobItem } from '#shared/lib/ai-generation-types'
import type { EditorProduct, EditorProductVariant } from '#shared/lib/product-types'

/** One generated page on Generate with AI's review screen (GeneratedPageCard). */
export interface GeneratedPage {
  index: number
  title: string
  slug: string
  error?: string
  item?: GenerationJobItem
  /** The plan entry had a draft that's since been deleted. */
  missing?: boolean
  /** Offer "Publish as homepage" — the page the plan made as the home page (or a single-page job). */
  homepageCandidate?: boolean
}

/** The editable fields of Media → file details (MediaDetailPanel). */
export interface MediaDetailForm {
  originalName: string
  altText: string
  caption: string
  folderId: string | null
  focalX: number | null
  focalY: number | null
}

/** A variant in the form: as the server sent it, plus the stock it had when the editor opened. */
export interface ProductFormVariant extends EditorProductVariant {
  /** What was loaded, so a stock change is saved as a difference (see products.ts). */
  stockWas: number | null
}

export interface ProductForm extends Omit<EditorProduct, 'variants'> {
  variants: ProductFormVariant[]
}

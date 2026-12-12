import { describe, it, expect } from 'vitest'
import {
  CANVAS_BLOCKS,
  getBlockDefinition,
} from '../../../../packages/canvas/src/blocks/definitions'

// ---------------------------------------------------------------------------
// Block registry structure
// ---------------------------------------------------------------------------

describe('CANVAS_BLOCKS registry', () => {
  it('contains all required built-in blocks', () => {
    const ids = CANVAS_BLOCKS.map(b => b.id)
    expect(ids).toContain('canvas-hero')
    expect(ids).toContain('canvas-text')
    expect(ids).toContain('canvas-image')
    expect(ids).toContain('canvas-video')
    expect(ids).toContain('canvas-video-gallery')
    expect(ids).toContain('canvas-columns')
    expect(ids).toContain('canvas-container')
    expect(ids).toContain('canvas-features')
    expect(ids).toContain('canvas-testimonial')
    expect(ids).toContain('canvas-cta')
    expect(ids).toContain('canvas-spacer')
    expect(ids).toContain('canvas-gdpr')
    expect(ids).toContain('canvas-footer')
    expect(ids).toContain('canvas-button')
    expect(ids).toContain('canvas-accordion')
    expect(ids).toContain('canvas-pricing')
    expect(ids).toContain('canvas-gallery')
    expect(ids).toContain('canvas-carousel')
    expect(ids).toContain('canvas-calendar')
    expect(ids).toContain('canvas-class-passes')
    expect(ids).toContain('canvas-links')
    expect(ids).toContain('canvas-posts')
    expect(ids).toContain('canvas-products')
    expect(ids).toContain('canvas-product')
    expect(ids).toContain('contact-form/form')
    expect(ids).toContain('dynamic-form/form')
    expect(ids).toContain('html-block/html')
    expect(ids).toContain('payments/memberships')
  })

  it('every block has required metadata fields', () => {
    for (const block of CANVAS_BLOCKS) {
      expect(typeof block.id, `${block.id} missing id`).toBe('string')
      expect(typeof block.name, `${block.id} missing name`).toBe('string')
      expect(typeof block.component, `${block.id} missing component`).toBe('string')
      expect(typeof block.category, `${block.id} missing category`).toBe('string')
      expect(Array.isArray(block.fields), `${block.id} fields not array`).toBe(true)
      expect(typeof block.defaultProps, `${block.id} missing defaultProps`).toBe('object')
    }
  })

  it('every block has unique ids', () => {
    const ids = CANVAS_BLOCKS.map(b => b.id)
    const unique = new Set(ids)
    expect(unique.size).toBe(ids.length)
  })

  it('every field with type select has non-empty options', () => {
    for (const block of CANVAS_BLOCKS) {
      for (const field of block.fields) {
        if (field.type === 'select') {
          expect(
            Array.isArray(field.options) && field.options.length > 0,
            `${block.id}.${field.key} select has no options`,
          ).toBe(true)
        }
      }
    }
  })

  it('every field with type list has well-formed sub-fields when present', () => {
    for (const block of CANVAS_BLOCKS) {
      for (const field of block.fields) {
        if (field.type === 'list' && field.fields) {
          expect(field.fields.length, `${block.id}.${field.key} list declares empty fields[]`).toBeGreaterThan(0)
          for (const sub of field.fields) {
            expect(typeof sub.key, `${block.id}.${field.key} sub-field missing key`).toBe('string')
            expect(typeof sub.label, `${block.id}.${field.key} sub-field missing label`).toBe('string')
            expect(typeof sub.type, `${block.id}.${field.key} sub-field missing type`).toBe('string')
          }
        }
      }
    }
  })

  it('every field with type list has a defaultProps value that parses as a JSON array', () => {
    for (const block of CANVAS_BLOCKS) {
      for (const field of block.fields) {
        if (field.type !== 'list') continue
        const raw = block.defaultProps[field.key]
        if (raw === undefined) continue // optional/conditional list fields may have no default
        expect(typeof raw, `${block.id}.${field.key} default is not a string`).toBe('string')
        const parsed = JSON.parse(raw as string) as unknown
        expect(Array.isArray(parsed), `${block.id}.${field.key} default does not parse to an array`).toBe(true)
        // Structured items (field.fields set) must be objects; plain-string items must be strings.
        for (const item of parsed as unknown[]) {
          if (field.fields) {
            expect(typeof item, `${block.id}.${field.key} item is not an object`).toBe('object')
          } else {
            expect(typeof item, `${block.id}.${field.key} item is not a string`).toBe('string')
          }
        }
      }
    }
  })
})

// ---------------------------------------------------------------------------
// GDPR block
// ---------------------------------------------------------------------------

describe('canvas-gdpr block definition', () => {
  const gdpr = CANVAS_BLOCKS.find(b => b.id === 'canvas-gdpr')!

  it('exists in the registry', () => {
    expect(gdpr).toBeDefined()
  })

  it('is in the cta category', () => {
    expect(gdpr.category).toBe('cta')
  })

  it('has targeting field with correct options', () => {
    const targeting = gdpr.fields.find(f => f.key === 'targeting')!
    expect(targeting).toBeDefined()
    expect(targeting.type).toBe('select')
    const values = (targeting.options as { value: string }[]).map(o => o.value)
    expect(values).toContain('everyone')
    expect(values).toContain('gdpr-only')
  })

  it('defaults to gdpr-only targeting', () => {
    expect(gdpr.defaultProps.targeting).toBe('gdpr-only')
  })

  it('has showPreferences toggle field', () => {
    const toggle = gdpr.fields.find(f => f.key === 'showPreferences')
    expect(toggle).toBeDefined()
    expect(toggle?.type).toBe('toggle')
  })

  it('preferencesLabel field is conditional on showPreferences', () => {
    const prefLabel = gdpr.fields.find(f => f.key === 'preferencesLabel')!
    expect(typeof prefLabel.condition).toBe('function')
    expect(prefLabel.condition!({ showPreferences: true })).toBe(true)
    expect(prefLabel.condition!({ showPreferences: false })).toBe(false)
  })

  it('has required colour fields', () => {
    const keys = gdpr.fields.map(f => f.key)
    expect(keys).toContain('bgColor')
    expect(keys).toContain('textColor')
    expect(keys).toContain('btnColor')
  })
})

// ---------------------------------------------------------------------------
// Columns block (nested slots)
// ---------------------------------------------------------------------------

describe('canvas-columns block definition', () => {
  const columns = CANVAS_BLOCKS.find(b => b.id === 'canvas-columns')!

  it('exists in the registry', () => {
    expect(columns).toBeDefined()
  })

  it('is in the layout category', () => {
    expect(columns.category).toBe('layout')
  })

  it('no longer has col1-col4 rich text props', () => {
    const keys = columns.fields.map(f => f.key)
    expect(keys).not.toContain('col1')
    expect(keys).not.toContain('col2')
    expect(keys).not.toContain('col3')
    expect(keys).not.toContain('col4')
  })

  it('declares 4 named slots for nested child blocks', () => {
    const slotIds = columns.slots?.map(s => s.id)
    expect(slotIds).toEqual(['col1', 'col2', 'col3', 'col4'])
  })

  it('col3/col4 slots are conditional on the columns count', () => {
    const col3 = columns.slots!.find(s => s.id === 'col3')!
    const col4 = columns.slots!.find(s => s.id === 'col4')!
    expect(col3.condition!({ columns: '2' })).toBe(false)
    expect(col3.condition!({ columns: '3' })).toBe(true)
    expect(col4.condition!({ columns: '3' })).toBe(false)
    expect(col4.condition!({ columns: '4' })).toBe(true)
  })

  it('col1/col2 have no condition — always visible', () => {
    const col1 = columns.slots!.find(s => s.id === 'col1')!
    const col2 = columns.slots!.find(s => s.id === 'col2')!
    expect(col1.condition).toBeUndefined()
    expect(col2.condition).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Footer block — col1Links/col2Links use the structured 'list' field type
// (label/url sub-fields) instead of a hand-typed JSON string, so an editor can't
// produce invalid JSON and crash the block at render time.
// ---------------------------------------------------------------------------

describe('canvas-footer block definition', () => {
  const footer = CANVAS_BLOCKS.find(b => b.id === 'canvas-footer')!

  it('exists in the registry', () => {
    expect(footer).toBeDefined()
  })

  it('col1Links/col2Links are structured list fields with label/url sub-fields', () => {
    for (const key of ['col1Links', 'col2Links']) {
      const field = footer.fields.find(f => f.key === key)!
      expect(field.type).toBe('list')
      expect(field.fields?.map(f => f.key)).toEqual(['label', 'url'])
    }
  })

  it('default links parse into the exact {label, url}[] shape CanvasBlockFooter.vue expects', () => {
    for (const key of ['col1Links', 'col2Links']) {
      const parsed = JSON.parse(footer.defaultProps[key] as string) as Array<{ label: string; url: string }>
      expect(parsed.length).toBeGreaterThan(0)
      for (const link of parsed) {
        expect(typeof link.label).toBe('string')
        expect(typeof link.url).toBe('string')
      }
    }
  })
})

// ---------------------------------------------------------------------------
// Accordion block — itemsJson uses the structured 'list' field type
// (question/answer sub-fields) instead of a hand-typed JSON string.
// ---------------------------------------------------------------------------

describe('canvas-accordion block definition', () => {
  const accordion = CANVAS_BLOCKS.find(b => b.id === 'canvas-accordion')!

  it('exists in the registry', () => {
    expect(accordion).toBeDefined()
  })

  it('itemsJson is a structured list field with question/answer sub-fields', () => {
    const field = accordion.fields.find(f => f.key === 'itemsJson')!
    expect(field.type).toBe('list')
    expect(field.fields?.map(f => f.key)).toEqual(['question', 'answer'])
  })

  it('default items parse into the exact {question, answer}[] shape CanvasBlockAccordion.vue expects', () => {
    const parsed = JSON.parse(accordion.defaultProps.itemsJson as string) as Array<{ question: string; answer: string }>
    expect(parsed.length).toBeGreaterThan(0)
    for (const item of parsed) {
      expect(typeof item.question).toBe('string')
      expect(typeof item.answer).toBe('string')
    }
  })
})

// ---------------------------------------------------------------------------
// Pricing block — plan1/2/3Features use the plain-string 'list' field type
// (no sub-fields — one text input per feature bullet).
// ---------------------------------------------------------------------------

describe('canvas-pricing block definition', () => {
  const pricing = CANVAS_BLOCKS.find(b => b.id === 'canvas-pricing')!

  it('exists in the registry', () => {
    expect(pricing).toBeDefined()
  })

  it('plan1/2/3Features are list fields with no sub-fields (plain string items)', () => {
    for (const key of ['plan1Features', 'plan2Features', 'plan3Features']) {
      const field = pricing.fields.find(f => f.key === key)!
      expect(field.type).toBe('list')
      expect(field.fields).toBeUndefined()
    }
  })

  it('plan3Features is conditional on numPlans === "3"', () => {
    const field = pricing.fields.find(f => f.key === 'plan3Features')!
    expect(field.condition!({ numPlans: '2' })).toBe(false)
    expect(field.condition!({ numPlans: '3' })).toBe(true)
  })

  it('has a currency symbol (an identifier, never translated) and a badge label, defaulting to the old $ and "Popular"', () => {
    expect(pricing.fields.find(f => f.key === 'currency')).toMatchObject({ type: 'text', translatable: false })
    expect(pricing.fields.find(f => f.key === 'popularLabel')).toMatchObject({ type: 'text' })
    expect(pricing.defaultProps).toMatchObject({ currency: '$', popularLabel: 'Popular' })
  })

  it('default features parse into a plain string[] for every plan', () => {
    for (const key of ['plan1Features', 'plan2Features', 'plan3Features']) {
      const parsed = JSON.parse(pricing.defaultProps[key] as string) as unknown[]
      expect(parsed.length).toBeGreaterThan(0)
      for (const feat of parsed) expect(typeof feat).toBe('string')
    }
  })
})

// ---------------------------------------------------------------------------
// Container block (nested slot)
// ---------------------------------------------------------------------------

describe('canvas-container block definition', () => {
  const container = CANVAS_BLOCKS.find(b => b.id === 'canvas-container')!

  it('exists in the registry', () => {
    expect(container).toBeDefined()
  })

  it('is in the layout category', () => {
    expect(container.category).toBe('layout')
  })

  it('declares a single default slot', () => {
    expect(container.slots).toEqual([{ id: 'default', label: 'Content' }])
  })

  it('has bgColor, maxWidth, and padding fields', () => {
    const keys = container.fields.map(f => f.key)
    expect(keys).toContain('bgColor')
    expect(keys).toContain('maxWidth')
    expect(keys).toContain('padding')
  })
})

// ---------------------------------------------------------------------------
// Video block
// ---------------------------------------------------------------------------

describe('canvas-video block definition', () => {
  const video = CANVAS_BLOCKS.find(b => b.id === 'canvas-video')!

  it('exists in the registry', () => {
    expect(video).toBeDefined()
  })

  it('is in the media category', () => {
    expect(video.category).toBe('media')
  })

  it('has url field of type url', () => {
    const urlField = video.fields.find(f => f.key === 'url')
    expect(urlField?.type).toBe('url')
  })

  it('has aspectRatio select with all expected values', () => {
    const ar = video.fields.find(f => f.key === 'aspectRatio')!
    expect(ar.type).toBe('select')
    const values = (ar.options as { value: string }[]).map(o => o.value)
    expect(values).toContain('16:9')
    expect(values).toContain('4:3')
    expect(values).toContain('1:1')
    expect(values).toContain('9:16')
  })

  it('defaults to 16:9 aspect ratio and no autoplay', () => {
    expect(video.defaultProps.aspectRatio).toBe('16:9')
    expect(video.defaultProps.autoplay).toBe(false)
    expect(video.defaultProps.muted).toBe(false)
  })

  it('muted field is conditional on autoplay', () => {
    const muted = video.fields.find(f => f.key === 'muted')!
    expect(typeof muted.condition).toBe('function')
    expect(muted.condition!({ autoplay: true })).toBe(true)
    expect(muted.condition!({ autoplay: false })).toBe(false)
  })
})

// ---------------------------------------------------------------------------
// Image block focal point
// ---------------------------------------------------------------------------

describe('canvas-image block definition', () => {
  const image = CANVAS_BLOCKS.find(b => b.id === 'canvas-image')!

  it('has focalX and focalY number fields', () => {
    const fx = image.fields.find(f => f.key === 'focalX')
    const fy = image.fields.find(f => f.key === 'focalY')
    expect(fx?.type).toBe('number')
    expect(fy?.type).toBe('number')
  })

  it('focal fields are constrained 0–100', () => {
    const fx = image.fields.find(f => f.key === 'focalX')!
    const fy = image.fields.find(f => f.key === 'focalY')!
    expect(fx.min).toBe(0)
    expect(fx.max).toBe(100)
    expect(fy.min).toBe(0)
    expect(fy.max).toBe(100)
  })

  it('defaults to the whole image, focusing where the media library says (no fixed focal point)', () => {
    expect(image.defaultProps.aspect).toBe('original')
    expect(image.defaultProps.focalX).toBeNull()
    expect(image.defaultProps.focalY).toBeNull()
  })

  it('shows the focal point fields only for a cropped shape', () => {
    const focal = image.fields.find(f => f.key === 'focalX')!
    expect(focal.condition?.({ aspect: 'original' })).toBe(false)
    expect(focal.condition?.({ aspect: '1/1' })).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Features block — numFeatures select field (string values end-to-end)
// ---------------------------------------------------------------------------

describe('canvas-features block definition', () => {
  const features = CANVAS_BLOCKS.find(b => b.id === 'canvas-features')!

  it('exists in the registry', () => {
    expect(features).toBeDefined()
  })

  it('numFeatures select options are all real strings, not numbers cast through unknown', () => {
    const numFeatures = features.fields.find(f => f.key === 'numFeatures')!
    expect(numFeatures.type).toBe('select')
    for (const opt of numFeatures.options!) {
      expect(typeof opt.value).toBe('string')
    }
    expect((numFeatures.options as { value: string }[]).map(o => o.value)).toEqual(['1', '2', '3', '4'])
  })

  it('defaults numFeatures to the string "3", matching the Pricing block convention', () => {
    expect(features.defaultProps.numFeatures).toBe('3')
    expect(typeof features.defaultProps.numFeatures).toBe('string')
  })

  it('feat2 fields are hidden only when numFeatures is "1"', () => {
    const feat2Title = features.fields.find(f => f.key === 'feat2Title')!
    expect(feat2Title.condition!({ numFeatures: '1' })).toBe(false)
    expect(feat2Title.condition!({ numFeatures: '2' })).toBe(true)
    expect(feat2Title.condition!({ numFeatures: '3' })).toBe(true)
    expect(feat2Title.condition!({ numFeatures: '4' })).toBe(true)
  })

  it('feat3 fields show only when numFeatures is "3" or "4"', () => {
    const feat3Title = features.fields.find(f => f.key === 'feat3Title')!
    expect(feat3Title.condition!({ numFeatures: '1' })).toBe(false)
    expect(feat3Title.condition!({ numFeatures: '2' })).toBe(false)
    expect(feat3Title.condition!({ numFeatures: '3' })).toBe(true)
    expect(feat3Title.condition!({ numFeatures: '4' })).toBe(true)
  })

  it('feat4 fields show only when numFeatures is "4"', () => {
    const feat4Title = features.fields.find(f => f.key === 'feat4Title')!
    expect(feat4Title.condition!({ numFeatures: '1' })).toBe(false)
    expect(feat4Title.condition!({ numFeatures: '2' })).toBe(false)
    expect(feat4Title.condition!({ numFeatures: '3' })).toBe(false)
    expect(feat4Title.condition!({ numFeatures: '4' })).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Carousel block
// ---------------------------------------------------------------------------

describe('canvas-carousel block definition', () => {
  const carousel = CANVAS_BLOCKS.find(b => b.id === 'canvas-carousel')!

  it('exists in the registry', () => {
    expect(carousel).toBeDefined()
  })

  it('is in the media category', () => {
    expect(carousel.category).toBe('media')
  })

  it('has an images field', () => {
    const images = carousel.fields.find(f => f.key === 'images')
    expect(images?.type).toBe('images')
  })

  it('has aspectRatio select with all expected values', () => {
    const ar = carousel.fields.find(f => f.key === 'aspectRatio')!
    expect(ar.type).toBe('select')
    const values = (ar.options as { value: string }[]).map(o => o.value)
    expect(values).toContain('16:9')
    expect(values).toContain('21:9')
    expect(values).toContain('4:3')
    expect(values).toContain('1:1')
  })

  it('defaults to autoplay enabled with a 5000ms interval', () => {
    expect(carousel.defaultProps.autoplay).toBe(true)
    expect(carousel.defaultProps.interval).toBe(5000)
  })

  it('interval field is conditional on autoplay', () => {
    const interval = carousel.fields.find(f => f.key === 'interval')!
    expect(typeof interval.condition).toBe('function')
    expect(interval.condition!({ autoplay: true })).toBe(true)
    expect(interval.condition!({ autoplay: false })).toBe(false)
  })

  it('has arrows and dots toggles defaulting to true', () => {
    const keys = carousel.fields.map(f => f.key)
    expect(keys).toContain('arrows')
    expect(keys).toContain('dots')
    expect(carousel.defaultProps.arrows).toBe(true)
    expect(carousel.defaultProps.dots).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Contact Form block
// ---------------------------------------------------------------------------

describe('contact-form/form block definition', () => {
  const block = CANVAS_BLOCKS.find(b => b.id === 'contact-form/form')!

  it('exists in the registry', () => {
    expect(block).toBeDefined()
  })

  it('is in the forms category', () => {
    expect(block.category).toBe('forms')
  })

  it('has title, description, and submitLabel fields', () => {
    const keys = block.fields.map(f => f.key)
    expect(keys).toContain('title')
    expect(keys).toContain('description')
    expect(keys).toContain('submitLabel')
  })
})

// ---------------------------------------------------------------------------
// Dynamic Form block
// ---------------------------------------------------------------------------

describe('dynamic-form/form block definition', () => {
  const block = CANVAS_BLOCKS.find(b => b.id === 'dynamic-form/form')!

  it('exists in the registry', () => {
    expect(block).toBeDefined()
  })

  it('is in the forms category', () => {
    expect(block.category).toBe('forms')
  })

  it('has a formSlug field to pick which form to embed', () => {
    const formSlug = block.fields.find(f => f.key === 'formSlug')
    expect(formSlug).toBeDefined()
    expect(formSlug?.type).toBe('text')
  })

  it('has title, description, and submitLabel fields', () => {
    const keys = block.fields.map(f => f.key)
    expect(keys).toContain('title')
    expect(keys).toContain('description')
    expect(keys).toContain('submitLabel')
  })

  it('defaults formSlug to an empty string', () => {
    expect(block.defaultProps.formSlug).toBe('')
  })
})

// ---------------------------------------------------------------------------
// Signup box (mailing list)
// ---------------------------------------------------------------------------

describe('mailing-list/signup block definition', () => {
  const block = CANVAS_BLOCKS.find(b => b.id === 'mailing-list/signup')!

  it('exists in the forms category, rendered by the app-owned SignupBlock', () => {
    expect(block).toBeDefined()
    expect(block.category).toBe('forms')
    expect(block.component).toBe('SignupBlock')
  })

  it('has title, description and button label fields with defaults', () => {
    const keys = block.fields.map(f => f.key)
    expect(keys).toEqual(expect.arrayContaining(['title', 'description', 'submitLabel']))
    expect(block.defaultProps.submitLabel).toBe('Subscribe')
  })
})

// ---------------------------------------------------------------------------
// HTML block
// ---------------------------------------------------------------------------

describe('html-block/html block definition', () => {
  const block = CANVAS_BLOCKS.find(b => b.id === 'html-block/html')!

  it('exists in the registry', () => {
    expect(block).toBeDefined()
  })

  it('is in the advanced category', () => {
    expect(block.category).toBe('advanced')
  })

  it('has an html textarea field', () => {
    const html = block.fields.find(f => f.key === 'html')
    expect(html?.type).toBe('textarea')
  })
})

describe('canvas-menu block definition', () => {
  const block = CANVAS_BLOCKS.find(b => b.id === 'canvas-menu')!

  it('exists, in the content category', () => {
    expect(block).toBeDefined()
    expect(block.category).toBe('content')
    expect(block.component).toBe('CanvasBlockMenu')
  })

  it('lists dishes as a list field whose price and dietary labels are never translated', () => {
    const items = block.fields.find(f => f.key === 'itemsJson')
    expect(items?.type).toBe('list')
    const sub = Object.fromEntries((items?.fields ?? []).map(f => [f.key, f]))
    expect(sub.name?.type).toBe('text')
    expect(sub.price?.translatable).toBe(false)
    expect(sub.dietary?.translatable).toBe(false)
  })

  it('keeps the currency code out of translation', () => {
    expect(block.fields.find(f => f.key === 'currency')?.translatable).toBe(false)
  })
})

describe('canvas-google-reviews block definition', () => {
  const block = CANVAS_BLOCKS.find(b => b.id === 'canvas-google-reviews')!

  it('exists, in the content category', () => {
    expect(block).toBeDefined()
    expect(block.category).toBe('content')
    expect(block.component).toBe('CanvasBlockGoogleReviews')
  })

  it('shows at most the five reviews Google gives, three by default', () => {
    const max = block.fields.find(f => f.key === 'maxReviews')
    expect(max?.type).toBe('number')
    expect(max?.max).toBe(5)
    expect(block.defaultProps.maxReviews).toBe(3)
  })
})

// ---------------------------------------------------------------------------
// Membership Pricing block
// ---------------------------------------------------------------------------

describe('payments/memberships block definition', () => {
  const block = CANVAS_BLOCKS.find(b => b.id === 'payments/memberships')!

  it('exists in the registry', () => {
    expect(block).toBeDefined()
  })

  it('is in the commerce category', () => {
    expect(block.category).toBe('commerce')
  })

  it('has title, subtitle, and ctaLabel fields', () => {
    const keys = block.fields.map(f => f.key)
    expect(keys).toContain('title')
    expect(keys).toContain('subtitle')
    expect(keys).toContain('ctaLabel')
  })
})

// ---------------------------------------------------------------------------
// getBlockDefinition lookup
// ---------------------------------------------------------------------------

describe('getBlockDefinition', () => {
  it('returns a block for a known id', () => {
    const def = getBlockDefinition('canvas-hero')
    expect(def).toBeDefined()
    expect(def?.id).toBe('canvas-hero')
  })

  it('returns undefined for an unknown id', () => {
    expect(getBlockDefinition('canvas-does-not-exist')).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Video URL parsing logic (mirrors CanvasBlockVideo.vue embedUrl)
// ---------------------------------------------------------------------------

// Extracted from CanvasBlockVideo.vue for isolated unit testing
function buildEmbedUrl(
  url: string,
  autoplay: boolean,
  muted: boolean,
): string | null {
  const raw = url.trim()
  if (!raw) return null

  // Cloudflare Stream
  const cfStream = raw.match(
    /(?:videodelivery\.net\/|cloudflarestream\.com\/|watch\.cloudflarestream\.com\/|^)([a-f0-9]{32})(?:\/iframe)?$/i,
  )
  if (cfStream) {
    const params = new URLSearchParams()
    if (autoplay) params.set('autoplay', 'true')
    if (muted) params.set('muted', 'true')
    params.set('controls', 'true')
    return `https://iframe.videodelivery.net/${cfStream[1]}?${params}`
  }

  // YouTube
  const yt = raw.match(
    /(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([\w-]{11})/,
  )
  if (yt) {
    const params = new URLSearchParams({ rel: '0', modestbranding: '1' })
    if (autoplay) params.set('autoplay', '1')
    if (muted) params.set('mute', '1')
    return `https://www.youtube.com/embed/${yt[1]}?${params}`
  }

  // Vimeo
  const vimeo = raw.match(/vimeo\.com\/(\d+)/)
  if (vimeo) {
    const params = new URLSearchParams()
    if (autoplay) params.set('autoplay', '1')
    if (muted) params.set('muted', '1')
    return `https://player.vimeo.com/video/${vimeo[1]}?${params}`
  }

  return null
}

describe('Video embed URL parsing', () => {
  describe('YouTube', () => {
    it('parses a standard youtube.com/watch URL', () => {
      const url = buildEmbedUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ', false, false)
      expect(url).toContain('youtube.com/embed/dQw4w9WgXcQ')
    })

    it('parses a short youtu.be URL', () => {
      const url = buildEmbedUrl('https://youtu.be/dQw4w9WgXcQ', false, false)
      expect(url).toContain('youtube.com/embed/dQw4w9WgXcQ')
    })

    it('parses an already-embedded youtube URL', () => {
      const url = buildEmbedUrl('https://www.youtube.com/embed/dQw4w9WgXcQ', false, false)
      expect(url).toContain('youtube.com/embed/dQw4w9WgXcQ')
    })

    it('includes autoplay param when enabled', () => {
      const url = buildEmbedUrl('https://youtu.be/dQw4w9WgXcQ', true, false)!
      expect(url).toContain('autoplay=1')
    })

    it('includes mute param when muted is enabled', () => {
      const url = buildEmbedUrl('https://youtu.be/dQw4w9WgXcQ', false, true)!
      expect(url).toContain('mute=1')
    })

    it('always includes rel=0 and modestbranding', () => {
      const url = buildEmbedUrl('https://youtu.be/dQw4w9WgXcQ', false, false)!
      expect(url).toContain('rel=0')
      expect(url).toContain('modestbranding=1')
    })
  })

  describe('Vimeo', () => {
    it('parses a vimeo.com URL', () => {
      const url = buildEmbedUrl('https://vimeo.com/123456789', false, false)
      expect(url).toContain('player.vimeo.com/video/123456789')
    })

    it('includes autoplay param when enabled', () => {
      const url = buildEmbedUrl('https://vimeo.com/987654321', true, false)!
      expect(url).toContain('autoplay=1')
    })

    it('includes muted param when enabled', () => {
      const url = buildEmbedUrl('https://vimeo.com/987654321', false, true)!
      expect(url).toContain('muted=1')
    })
  })

  describe('Cloudflare Stream', () => {
    const cfUid = 'abcdef1234567890abcdef1234567890'

    it('parses a videodelivery.net URL', () => {
      const url = buildEmbedUrl(`https://iframe.videodelivery.net/${cfUid}`, false, false)
      expect(url).toContain(`iframe.videodelivery.net/${cfUid}`)
    })

    it('parses a bare 32-char hex UID', () => {
      const url = buildEmbedUrl(cfUid, false, false)
      expect(url).toContain(`iframe.videodelivery.net/${cfUid}`)
    })

    it('always includes controls=true', () => {
      const url = buildEmbedUrl(cfUid, false, false)!
      expect(url).toContain('controls=true')
    })

    it('includes autoplay when enabled', () => {
      const url = buildEmbedUrl(cfUid, true, false)!
      expect(url).toContain('autoplay=true')
    })

    it('includes muted when enabled', () => {
      const url = buildEmbedUrl(cfUid, false, true)!
      expect(url).toContain('muted=true')
    })
  })

  describe('invalid / unrecognised URLs', () => {
    it('returns null for an empty string', () => {
      expect(buildEmbedUrl('', false, false)).toBeNull()
    })

    it('returns null for a non-video URL', () => {
      expect(buildEmbedUrl('https://example.com/page', false, false)).toBeNull()
    })

    it('returns null for a random string', () => {
      expect(buildEmbedUrl('not a url at all', false, false)).toBeNull()
    })
  })
})

describe('canvas-video-gallery block definition', () => {
  const gallery = CANVAS_BLOCKS.find(b => b.id === 'canvas-video-gallery')!

  it('is a media block whose list of links is never machine-translated', () => {
    expect(gallery.category).toBe('media')
    const videos = gallery.fields.find(f => f.key === 'videos')!
    expect(videos.type).toBe('textarea')
    expect(videos.translatable).toBe(false)
  })

  it('defaults to a 3-column 16:9 grid with titles', () => {
    expect(gallery.defaultProps).toMatchObject({ columns: '3', aspectRatio: '16:9', showTitles: true })
  })
})

describe('canvas-hero background video', () => {
  const hero = CANVAS_BLOCKS.find(b => b.id === 'canvas-hero')!

  it('has a background video link the AI never fills in, and a dim control shown only with one', () => {
    const video = hero.fields.find(f => f.key === 'bgVideo')!
    expect(video.type).toBe('url')
    expect(video.ai).toBe(false)
    const dim = hero.fields.find(f => f.key === 'bgVideoDim')!
    expect(dim.condition!({ bgVideo: '' })).toBe(false)
    expect(dim.condition!({ bgVideo: 'https://youtu.be/dQw4w9WgXcQ' })).toBe(true)
  })
})

describe('starter blocks: before & after, logo strip, map', () => {
  it('registers each with a component', async () => {
    const { BUILTIN_BLOCK_COMPONENTS } = await import('../../../../packages/canvas/src/blocks/components')
    for (const id of ['canvas-before-after', 'canvas-logos', 'canvas-map']) {
      expect(getBlockDefinition(id), id).toBeDefined()
      expect(BUILTIN_BLOCK_COMPONENTS[id], id).toBeDefined()
    }
  })

  it('only offers photo blocks to the AI when the library has images', () => {
    expect(getBlockDefinition('canvas-before-after')!.ai?.requires).toContain('media')
    expect(getBlockDefinition('canvas-logos')!.ai?.requires).toContain('media')
  })

  it('never translates the map address, and shows coordinates only for OpenStreetMap', () => {
    const def = getBlockDefinition('canvas-map')!
    expect(def.fields.find(f => f.key === 'address')!.translatable).toBe(false)
    const lat = def.fields.find(f => f.key === 'latitude')!
    expect(lat.condition!({ provider: 'osm' })).toBe(true)
    expect(lat.condition!({ provider: 'google' })).toBe(false)
    expect(def.defaultProps.clickToLoad).toBe(true)
  })
})

describe('map URLs', async () => {
  const { mapEmbedUrl, mapLinkUrl, mapCoordinates } = await import('../../../../packages/canvas/src/utils/map')

  it('embeds Google Maps by address with no API key', () => {
    expect(mapEmbedUrl({ provider: 'google', address: '10 High St, York', zoom: 15 }))
      .toBe('https://maps.google.com/maps?q=10%20High%20St%2C%20York&z=15&output=embed')
    expect(mapLinkUrl({ provider: 'google', address: '10 High St, York' }))
      .toBe('https://www.google.com/maps/search/?api=1&query=10%20High%20St%2C%20York')
  })

  it('prefers coordinates over the address when both are set', () => {
    expect(mapEmbedUrl({ address: 'ignored', latitude: 53.96, longitude: -1.08 })).toContain('q=53.96%2C-1.08')
  })

  it('needs coordinates for OpenStreetMap, and centres the box on them', () => {
    expect(mapEmbedUrl({ provider: 'osm', address: 'York' })).toBeNull()
    const url = mapEmbedUrl({ provider: 'osm', latitude: 53.96, longitude: -1.08, zoom: 10 })!
    expect(url).toContain('marker=53.96000%2C-1.08000')
    const bbox = decodeURIComponent(url.match(/bbox=([^&]+)/)![1]!).split(',').map(Number)
    expect((bbox[0]! + bbox[2]!) / 2).toBeCloseTo(-1.08, 4)
    expect((bbox[1]! + bbox[3]!) / 2).toBeCloseTo(53.96, 4)
  })

  it('treats empty, default or out-of-range coordinates as unset', () => {
    expect(mapEmbedUrl({ provider: 'google', address: '  ' })).toBeNull()
    expect(mapCoordinates({ latitude: 0, longitude: 0 })).toBeNull()
    expect(mapCoordinates({ latitude: 95, longitude: 0 })).toBeNull()
    expect(mapCoordinates({ latitude: '51.5', longitude: '-0.12' })).toEqual({ lat: 51.5, lng: -0.12 })
  })

  it('clamps the zoom', () => {
    expect(mapEmbedUrl({ address: 'x', zoom: 99 })).toContain('z=19')
    expect(mapEmbedUrl({ address: 'x', zoom: 'abc' })).toContain('z=14')
  })
})

describe('canvas-hours block', () => {
  it('is registered with a component and takes its hours from settings, not fields', async () => {
    const { BUILTIN_BLOCK_COMPONENTS } = await import('../../../../packages/canvas/src/blocks/components')
    const def = getBlockDefinition('canvas-hours')!
    expect(BUILTIN_BLOCK_COMPONENTS['canvas-hours']).toBeDefined()
    expect(def.fields.map(f => f.key)).not.toContain('hours')
    expect(def.defaultProps.showStatus).toBe(true)
  })
})

describe('canvas-availability block', () => {
  it('is registered with a component, kept out of AI pages, and takes its nights from the page, not fields', async () => {
    const { BUILTIN_BLOCK_COMPONENTS } = await import('../../../../packages/canvas/src/blocks/components')
    const def = getBlockDefinition('canvas-availability')!
    expect(BUILTIN_BLOCK_COMPONENTS['canvas-availability']).toBeDefined()
    expect(def.ai?.exclude).toBe(true)
    expect(def.fields.map(f => f.key)).not.toContain('booked')
    expect(def.defaultProps.months).toBe(6)
  })

  it('takes enquiries only when switched on, with the stay settings shown only then', () => {
    const def = getBlockDefinition('canvas-availability')!
    expect(def.defaultProps).toMatchObject({ enquiries: false, minNights: 1, maxGuests: 6 })
    const minNights = def.fields.find(f => f.key === 'minNights')!
    expect(minNights.condition?.({ enquiries: false })).toBe(false)
    expect(minNights.condition?.({ enquiries: true })).toBe(true)
  })
})

describe('canvas-chat block', () => {
  it('is registered and kept out of AI pages', async () => {
    const { BUILTIN_BLOCK_COMPONENTS } = await import('../../../../packages/canvas/src/blocks/components')
    const def = getBlockDefinition('canvas-chat')!
    expect(BUILTIN_BLOCK_COMPONENTS['canvas-chat']).toBeDefined()
    expect(def.ai?.exclude).toBe(true)
    expect(def.defaultProps).toMatchObject({ title: 'Ask us anything', chatHeading: '' })
  })
})

describe('canvas-appointment block', () => {
  it('is registered, kept out of AI pages, and its refund rule only shows for a paid service', async () => {
    const { BUILTIN_BLOCK_COMPONENTS } = await import('../../../../packages/canvas/src/blocks/components')
    const def = getBlockDefinition('canvas-appointment')!
    expect(BUILTIN_BLOCK_COMPONENTS['canvas-appointment']).toBeDefined()
    expect(def.ai?.exclude).toBe(true)
    const cancel = def.fields.find(f => f.key === 'cancelHours')!
    expect(cancel.condition?.({ price: '' })).toBe(false)
    expect(cancel.condition?.({ price: 40 })).toBe(true)
    // Request mode is opt-in: existing blocks keep booking straight away.
    expect(def.defaultProps.approval).toBe(false)
    expect(def.fields.find(f => f.key === 'approval')?.type).toBe('toggle')
    expect(def.defaultProps).toMatchObject({ duration: 60, step: 30, noticeHours: 12 })
  })
})

describe('canvas-links block', () => {
  it('is registered, picks a menu from the site, and is kept out of AI pages', async () => {
    const { BUILTIN_BLOCK_COMPONENTS } = await import('../../../../packages/canvas/src/blocks/components')
    const def = getBlockDefinition('canvas-links')!
    expect(BUILTIN_BLOCK_COMPONENTS['canvas-links']).toBeDefined()
    expect(def.ai?.exclude).toBe(true)
    const menuField = def.fields.find(f => f.key === 'menuId')!
    expect(menuField).toMatchObject({ source: 'menus', translatable: false })
    expect(def.defaultProps).toMatchObject({ menuId: '', layout: 'row', align: 'left' })
  })
})

describe('block picker keywords (QA GAP-007)', () => {
  const keywordsOf = (id: string) => CANVAS_BLOCKS.find(b => b.id === id)?.keywords ?? []

  it('finds blocks by the everyday words people search for', () => {
    expect(keywordsOf('canvas-pricing')).toContain('price')
    expect(keywordsOf('payments/memberships')).toContain('price')
    expect(keywordsOf('mailing-list/signup')).toContain('newsletter')
    expect(keywordsOf('canvas-products')).toContain('shop')
    expect(keywordsOf('canvas-image')).toContain('photo')
  })

  it('keeps keywords lower-case, so the case-folded search matches them', () => {
    for (const b of CANVAS_BLOCKS) {
      for (const k of b.keywords ?? []) expect(k).toBe(k.toLowerCase())
    }
  })
})

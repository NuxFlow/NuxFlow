import { describe, expect, it } from 'vitest'
import {
  applySeoPanelFields, buildContentSaveBody, createEditorForm, eventDateForForm, eventDateForSave,
  fillEditorForm, isEmptyBody, newProductForm, prefillFromCalendar, seoPanelFields, withWorkingCopy,
  type ContentEditorItem, type SaveBodyContext,
} from '../../app/utils/content-editor-form'

const TZ = 'Europe/London'

function ctx(over: Partial<SaveBodyContext> = {}): SaveBodyContext {
  return {
    timeZone: TZ, status: 'draft', scheduledAt: undefined, isNew: false, autosave: false,
    storedPublishedAt: null, storedAuthorId: null, includeFields: false, newPassword: undefined,
    aiAssist: null, expectedVersion: 3, toWorkingCopy: false, workingCopyVersion: null, applyDraft: false,
    ...over,
  }
}

function item(over: Partial<ContentEditorItem> = {}): ContentEditorItem {
  return { title: 'Hello', slug: 'hello', status: 'draft', ...over }
}

describe('isEmptyBody', () => {
  it('treats missing, empty Canvas and empty paragraphs as empty', () => {
    expect(isEmptyBody(null)).toBe(true)
    expect(isEmptyBody({ type: 'canvas', blocks: [] })).toBe(true)
    expect(isEmptyBody({ type: 'doc', content: [{ type: 'paragraph' }, { type: 'paragraph', content: [] }] })).toBe(true)
  })
  it('sees blocks and text', () => {
    expect(isEmptyBody({ type: 'canvas', blocks: [{ id: 'a' }] })).toBe(false)
    expect(isEmptyBody({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] })).toBe(false)
    expect(isEmptyBody({ type: 'doc', content: [{ type: 'image' }] })).toBe(false)
  })
})

describe('newProductForm', () => {
  it('starts with one physical variant with its own id', () => {
    const a = newProductForm()
    const b = newProductForm()
    expect(a.variants).toHaveLength(1)
    expect(a.variants[0]!.kind).toBe('physical')
    expect(a.variants[0]!.id).not.toBe(b.variants[0]!.id)
  })
})

describe('event dates', () => {
  it('round-trips an all-day date without moving it', () => {
    const stored = eventDateForSave('2026-12-25', true, TZ)!
    expect(eventDateForForm(stored, true, TZ)).toBe('2026-12-25')
  })
  it('round-trips a timed event through the site wall clock', () => {
    const stored = eventDateForSave('2026-07-01T09:30', false, TZ)!
    expect(stored).toBe('2026-07-01T08:30:00.000Z')
    expect(eventDateForForm(stored, false, TZ)).toBe('2026-07-01T09:30')
  })
  it('saves an empty box as no date', () => {
    expect(eventDateForSave('', false, TZ)).toBeNull()
  })
})

describe('withWorkingCopy', () => {
  it('lays the working copy over the live page but keeps the stored password flag', () => {
    const live = item({ title: 'Live', settings: { access: 'password', hasPassword: true }, draft: { data: { title: 'Draft', settings: { access: 'password' } }, version: 2, updatedAt: '', authorName: null } })
    const merged = withWorkingCopy(live)
    expect(merged.title).toBe('Draft')
    expect(merged.settings).toEqual({ access: 'password', hasPassword: true })
  })
  it('leaves an item without a working copy alone', () => {
    const live = item()
    expect(withWorkingCopy(live)).toBe(live)
  })
})

describe('fillEditorForm', () => {
  it('fills settings-held fields and defaults', () => {
    const form = createEditorForm()
    fillEditorForm(form, item({
      settings: { access: 'members', socialTitle: 'Share me', intakeFormId: 'f1', featuredImage: { alt: 'A cat', focalX: 10, focalY: 20 } },
      eventStatus: null,
    }), TZ)
    expect(form.access).toBe('members')
    expect(form.socialTitle).toBe('Share me')
    expect(form.intakeFormId).toBe('f1')
    expect(form.featuredAlt).toBe('A cat')
    expect([form.featuredFocalX, form.featuredFocalY]).toEqual([10, 20])
    expect(form.eventStatus).toBe('scheduled')
    expect(form.eventPassesAllowed).toBe(true)
    expect(form.pagePassword).toBe('')
  })
  it('keeps a product\'s stock baseline and gives an unsaved product a starting variant', () => {
    const form = createEditorForm()
    fillEditorForm(form, item({ typeSlug: 'product', product: { optionNames: [], images: [], variants: [{ ...newProductForm().variants[0]!, stock: 5 }] } }), TZ)
    expect(form.product!.variants[0]!.stockWas).toBe(5)

    const fresh = createEditorForm()
    fillEditorForm(fresh, item({ typeSlug: 'product' }), TZ)
    expect(fresh.product?.variants).toHaveLength(1)

    const translation = createEditorForm()
    fillEditorForm(translation, item({ typeSlug: 'product', sourceItemId: 'x' }), TZ)
    expect(translation.product).toBeNull()
  })
})

describe('prefillFromCalendar', () => {
  const slugFor = (t: string) => t.toLowerCase().replace(/\s+/g, '-')
  it('sets the title and slug, and a future publish date', () => {
    const form = createEditorForm()
    const scheduled = prefillFromCalendar(form, { title: 'Big News', date: '2026-12-30' }, { isEvent: false, today: '2026-12-21', slugFor })
    expect(scheduled).toBe(true)
    expect(form.slug).toBe('big-news')
    expect(form.scheduledAt).toBe('2026-12-30T09:00')
  })
  it('gives an event its start instead, and ignores past or malformed days', () => {
    const event = createEditorForm()
    expect(prefillFromCalendar(event, { date: '2026-12-30' }, { isEvent: true, today: '2026-12-21', slugFor })).toBe(false)
    expect(event.eventStartAt).toBe('2026-12-30T09:00')

    const past = createEditorForm()
    expect(prefillFromCalendar(past, { date: '2026-01-01' }, { isEvent: false, today: '2026-12-21', slugFor })).toBe(false)
    expect(past.scheduledAt).toBeUndefined()

    const bad = createEditorForm()
    expect(prefillFromCalendar(bad, { date: 'soon' }, { isEvent: true, today: '2026-12-21', slugFor })).toBe(false)
    expect(bad.eventStartAt).toBe('')
  })
})

describe('buildContentSaveBody', () => {
  it('sends version and save mode only for a saved item', () => {
    const form = createEditorForm()
    form.title = 'T'
    expect(buildContentSaveBody(form, ctx({ autosave: true }))).toMatchObject({ saveMode: 'autosave', expectedVersion: 3 })
    const created = buildContentSaveBody(form, ctx({ isNew: true }))
    expect(created).not.toHaveProperty('saveMode')
    expect(created).not.toHaveProperty('expectedVersion')
  })

  it('stores defaults as null so older items do not look changed', () => {
    const body = buildContentSaveBody(createEditorForm(), ctx())
    expect(body.eventPassesAllowed).toBeNull()
    expect(body.eventStatus).toBeNull()
    expect(body.eventCurrency).toBeNull()
    expect(body.canonicalUrl).toBeNull()
    expect(body).not.toHaveProperty('fields')
    expect(body).not.toHaveProperty('product')
    expect(body.settings).toEqual({ access: 'public' })
  })

  it('keeps a reminder of 0 hours (no reminder) but drops 0 for other hour fields', () => {
    const form = createEditorForm()
    form.eventReminderHours = 0
    form.eventSecondReminderHours = 0
    const body = buildContentSaveBody(form, ctx())
    expect(body.eventReminderHours).toBe(0)
    expect(body.eventSecondReminderHours).toBeNull()
  })

  it('targets the working copy, with its version even when it is the first', () => {
    const body = buildContentSaveBody(createEditorForm(), ctx({ toWorkingCopy: true, workingCopyVersion: 0 }))
    expect(body).toMatchObject({ target: 'draft', expectedDraftVersion: 0 })
    expect(buildContentSaveBody(createEditorForm(), ctx({ toWorkingCopy: true }))).not.toHaveProperty('expectedDraftVersion')
    expect(buildContentSaveBody(createEditorForm(), ctx({ applyDraft: true }))).toMatchObject({ applyDraft: true })
    expect(buildContentSaveBody(createEditorForm(), ctx({ applyDraft: true, isNew: true }))).not.toHaveProperty('applyDraft')
  })

  it('clears a stored publish date the form emptied, and only sends a changed author', () => {
    const form = createEditorForm()
    form.authorId = 'u1'
    expect(buildContentSaveBody(form, ctx({ storedPublishedAt: '2026-01-01T00:00:00.000Z', storedAuthorId: 'u1' })))
      .toMatchObject({ publishedAt: null })
    expect(buildContentSaveBody(form, ctx({ storedAuthorId: 'u1' }))).not.toHaveProperty('authorId')
    expect(buildContentSaveBody(form, ctx({ storedAuthorId: 'u2' }))).toMatchObject({ authorId: 'u1' })
  })

  it('puts the featured image details and trimmed social text in settings', () => {
    const form = createEditorForm()
    form.ogImage = '/img.jpg'
    form.featuredAlt = ' A cat '
    form.socialTitle = '  Share  '
    form.podcast.audioUrl = '/ep.mp3'
    const body = buildContentSaveBody(form, ctx({ includeFields: true, newPassword: 'pw' }))
    expect(body.settings).toMatchObject({ featuredImage: { alt: 'A cat', focalX: null, focalY: null }, socialTitle: 'Share' })
    expect(body.settings).toHaveProperty('podcast')
    expect(body).toMatchObject({ fields: {}, pagePassword: 'pw' })
  })
})

describe('SEO panel fields', () => {
  it('round-trips, and never lets the panel set hasPassword', () => {
    const form = createEditorForm()
    form.hasPassword = true
    applySeoPanelFields(form, { ...seoPanelFields(form), seoTitle: 'New', hasPassword: false, access: undefined })
    expect(form.seoTitle).toBe('New')
    expect(form.access).toBe('public')
    expect(form.hasPassword).toBe(true)
  })
})

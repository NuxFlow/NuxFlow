import { describe, it, expect } from 'vitest'
import {
  fieldDefsProblem,
  normalizeFieldValues,
  pageDetails,
  parseFieldDefs,
  sanitizeCustomRichText,
  type CustomFieldDef,
} from '../../shared/lib/custom-fields'

describe('extended custom field types', () => {
  const defs: CustomFieldDef[] = parseFieldDefs({
    fields: [
      { key: 'contact_email', label: 'Contact email', type: 'email', required: true },
      { key: 'floor_plan', label: 'Floor plan', type: 'media' },
      { key: 'brochure', label: 'Brochure', type: 'media' },
      { key: 'agent', label: 'Listing agent', type: 'relation' },
      { key: 'notes', label: 'Notes', type: 'richtext' },
      {
        key: 'rooms',
        label: 'Rooms',
        type: 'repeater',
        subFields: [
          { key: 'name', label: 'Room', type: 'text' },
          { key: 'area', label: 'Area', type: 'number' },
          { key: 'link', label: 'Tour', type: 'url' },
        ],
      },
    ],
  })

  it('validates repeater definitions require at least one sub-field', () => {
    expect(fieldDefsProblem([{ key: 'rows', label: 'Rows', type: 'repeater', subFields: [] }]))
      .toContain('at least one sub-field')
    expect(fieldDefsProblem([{ key: 'rows', label: 'Rows', type: 'repeater', subFields: [{ key: 'a', label: 'A', type: 'text' }] }]))
      .toBeNull()
  })

  it('normalizes email, media, relation, richtext, and repeater values', () => {
    const out = normalizeFieldValues(defs, {
      contact_email: ' hello@example.com ',
      floor_plan: '/_nuxflow/media/site-1/plan.png',
      brochure: 'https://cdn.example.com/brochure.pdf',
      agent: { id: 'item-1', title: 'Jane Doe', path: '/team/jane-doe' },
      notes: '<p>Hello <script>alert(1)</script><strong>world</strong></p>',
      rooms: [
        { name: 'Kitchen', area: '24', link: 'https://example.com/tour' },
        { name: '', area: '' }, // empty row dropped
      ],
    }, { requireAll: true })

    expect(out.contact_email).toBe('hello@example.com')
    expect(out.floor_plan).toBe('/_nuxflow/media/site-1/plan.png')
    expect(out.agent).toEqual({ id: 'item-1', title: 'Jane Doe', path: '/team/jane-doe' })
    expect(out.notes).toBe('<p>Hello <strong>world</strong></p>')
    expect(out.rooms).toEqual([{ name: 'Kitchen', area: 24, link: 'https://example.com/tour' }])
  })

  it('rejects invalid email, unsafe media URL, and invalid relation path', () => {
    expect(() => normalizeFieldValues(defs, { contact_email: 'not-an-email' })).toThrow(/email/i)
    expect(() => normalizeFieldValues(defs, { floor_plan: 'javascript:alert(1)' })).toThrow(/media URL/i)
    expect(() => normalizeFieldValues(defs, { agent: { id: '1', title: 'Bad', path: 'https://evil.com' } })).toThrow(/valid item/i)
  })

  it('sanitizes event handlers and javascript hrefs in richtext', () => {
    const clean = sanitizeCustomRichText('<a href="javascript:alert(1)" onclick="steal()">Click</a><iframe src="x"></iframe>')
    expect(clean).not.toContain('javascript:')
    expect(clean).not.toContain('onclick')
    expect(clean).not.toContain('<iframe')
  })

  it('stops the bypasses the old regex sanitizer let through', () => {
    const payloads = [
      '<svg/onload=alert(1)>',
      '<img src=x/onerror=alert(1)>',
      '<a href=javascript:alert(1)>x</a>',
      '<a href="&#106;avascript:alert(1)">x</a>',
      '<scr<script>ipt>alert(1)</script>',
      '<meta http-equiv="refresh" content="0;url=https://evil.example">',
      '<base href="https://evil.example/">',
      '<math><mtext><a href="javascript:alert(1)">x</a></mtext></math>',
    ]
    for (const p of payloads) {
      const clean = sanitizeCustomRichText(p).toLowerCase()
      expect(clean, p).not.toMatch(/<(svg|meta|base|math|script)\b/)
      expect(clean, p).not.toMatch(/\son\w+\s*=/)
      expect(clean, p).not.toContain('javascript:')
      expect(clean, p).not.toContain('&#106;')
    }
    expect(sanitizeCustomRichText('<p><strong>Hi</strong> <a href="https://x.test">x</a></p>'))
      .toBe('<p><strong>Hi</strong> <a href="https://x.test">x</a></p>')
  })

  it('formats pageDetails for all 5 new types', () => {
    const details = pageDetails(defs, {
      contact_email: 'hello@example.com',
      floor_plan: '/_nuxflow/media/site-1/plan.png',
      brochure: '/_nuxflow/media/site-1/brochure.pdf',
      agent: { id: 'item-1', title: 'Jane Doe', path: '/team/jane-doe' },
      notes: '<p>Bright &amp; sunny</p>',
      rooms: [{ name: 'Kitchen', area: 24 }],
    })

    const byKey = Object.fromEntries(details.map(d => [d.key, d]))
    expect(byKey.contact_email?.href).toBe('mailto:hello@example.com')
    expect(byKey.floor_plan?.imageUrl).toBe('/_nuxflow/media/site-1/plan.png')
    expect(byKey.brochure?.href).toBe('/_nuxflow/media/site-1/brochure.pdf')
    expect(byKey.agent?.href).toBe('/team/jane-doe')
    expect(byKey.agent?.isInternal).toBe(true)
    expect(byKey.notes?.html).toBe('<p>Bright &amp; sunny</p>')
    expect(byKey.rooms?.rows).toEqual([[{ label: 'Room', value: 'Kitchen' }, { label: 'Area', value: '24' }]])
  })
})

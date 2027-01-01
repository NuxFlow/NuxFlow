import { describe, expect, it } from 'vitest'
import { extractContentSearchText } from '../../server/utils/search'

describe('extractContentSearchText', () => {
  it('extracts human-readable text from Canvas JSON-encoded props without indexing JSON syntax', () => {
    const canvasDoc = {
      type: 'canvas',
      blocks: [
        {
          id: 'menu-1',
          type: 'canvas-menu',
          props: {
            heading: 'Morning Bake',
            itemsJson: JSON.stringify([
              {
                section: 'Viennoiserie',
                name: 'Cardamom Bun',
                price: '£4.20',
                description: 'Stone-ground rye and freshly cracked cardamom.',
              },
            ]),
          },
        },
        {
          id: 'acc-1',
          type: 'canvas-accordion',
          props: {
            itemsJson: JSON.stringify([
              {
                title: 'Allergens & Dietary',
                content: '<p>We bake with organic wheat and cultured butter.</p>',
              },
            ]),
          },
        },
      ],
    }

    const text = extractContentSearchText(canvasDoc, 'Freshly baked daily', 'Artisan bakery menu')

    expect(text).toContain('Morning Bake')
    expect(text).toContain('Viennoiserie')
    expect(text).toContain('Cardamom Bun')
    expect(text).toContain('Stone-ground rye and freshly cracked cardamom.')
    expect(text).toContain('Allergens & Dietary')
    expect(text).toContain('We bake with organic wheat and cultured butter.')
    expect(text).toContain('Freshly baked daily')

    expect(text).not.toContain('[{')
    expect(text).not.toContain('"section"')
    expect(text).not.toContain('"itemsJson"')
  })

  it('falls back to plain text extraction when bracketed text is not valid JSON', () => {
    const canvasDoc = {
      type: 'canvas',
      blocks: [
        {
          id: 'txt-1',
          type: 'canvas-text',
          props: {
            content: '<p>[Note: seasonal hours apply]</p>',
          },
        },
      ],
    }

    const text = extractContentSearchText(canvasDoc, null, 'Artisan bakery menu')
    expect(text).toContain('[Note: seasonal hours apply]')
    expect(text).toContain('Artisan bakery menu')
  })

  it('decodes entities once and leaves out script and style contents', () => {
    const canvasDoc = {
      type: 'canvas',
      blocks: [{
        id: 'txt-1',
        type: 'canvas-text',
        props: { content: '<p>Write &amp;lt;br&amp;gt; for a break &amp; rest</p><script>track()</script ><style>.x{}</style\n>' },
      }],
    }

    const text = extractContentSearchText(canvasDoc, null, null)
    expect(text).toContain('Write &lt;br&gt; for a break & rest')
    expect(text).not.toContain('track()')
    expect(text).not.toContain('.x{}')
  })
})

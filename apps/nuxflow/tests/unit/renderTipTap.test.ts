import { describe, it, expect } from 'vitest'
import { renderTipTap } from '../../shared/lib/render-tiptap'

// Helpers to build TipTap nodes concisely
const text = (t: string, ...marks: object[]) => ({
  type: 'text', text: t,
  ...(marks.length ? { marks } : {}),
})
const doc = (...content: object[]) => ({ type: 'doc', content })
const p = (...content: object[]) => ({ type: 'paragraph', content })
const h = (level: number, ...content: object[]) => ({ type: 'heading', attrs: { level }, content })
const ul = (...items: object[]) => ({ type: 'bulletList', content: items })
const ol = (start: number, ...items: object[]) => ({ type: 'orderedList', attrs: { start }, content: items })
const li = (...content: object[]) => ({ type: 'listItem', content })
const bold = { type: 'bold' }
const italic = { type: 'italic' }
const code = { type: 'code' }
const strike = { type: 'strike' }

describe('renderTipTap', () => {
  describe('edge cases', () => {
    it('returns empty string for null input', () => {
      expect(renderTipTap(null)).toBe('')
    })

    it('returns empty string for non-object input', () => {
      expect(renderTipTap('hello')).toBe('')
      expect(renderTipTap(42)).toBe('')
    })

    it('renders an array of nodes', () => {
      const result = renderTipTap([p(text('A')), p(text('B'))])
      expect(result).toBe('<p>A</p><p>B</p>')
    })
  })

  describe('doc node', () => {
    it('renders doc by concatenating its children', () => {
      expect(renderTipTap(doc(p(text('Hello'))))).toBe('<p>Hello</p>')
    })
  })

  describe('paragraph', () => {
    it('renders a paragraph with text', () => {
      expect(renderTipTap(p(text('Hello world')))).toBe('<p>Hello world</p>')
    })

    it('renders an empty paragraph as <p><br></p>', () => {
      expect(renderTipTap({ type: 'paragraph' })).toBe('<p><br></p>')
    })
  })

  describe('headings', () => {
    it('renders h1 through h6', () => {
      for (let l = 1; l <= 6; l++) {
        expect(renderTipTap(h(l, text('Title')))).toBe(`<h${l} id="title">Title</h${l}>`)
      }
    })

    it('clamps heading level to 1 when below range', () => {
      expect(renderTipTap({ type: 'heading', attrs: { level: 0 }, content: [text('X')] }))
        .toBe('<h1 id="x">X</h1>')
    })

    it('clamps heading level to 6 when above range', () => {
      expect(renderTipTap({ type: 'heading', attrs: { level: 9 }, content: [text('X')] }))
        .toBe('<h6 id="x">X</h6>')
    })

    it('gives each heading an anchor id, unique within the document', () => {
      const doc = { type: 'doc', content: [h(2, text('Costs & VAT')), h(2, text('FAQ')), h(3, text('FAQ')), h(2, text('Prix: été'))] }
      const html = renderTipTap(doc)
      expect(html).toContain('<h2 id="costs-vat">')
      expect(html).toContain('<h2 id="faq">')
      expect(html).toContain('<h3 id="faq-2">')
      expect(html).toContain('<h2 id="prix-été">')
    })

    it('starts the count again for each document', () => {
      expect(renderTipTap(h(2, text('FAQ')))).toBe('<h2 id="faq">FAQ</h2>')
      expect(renderTipTap(h(2, text('FAQ')))).toBe('<h2 id="faq">FAQ</h2>')
    })

    it('escapes the id and never lets heading text break out of it', () => {
      expect(renderTipTap(h(2, text('"><script>')))).toBe('<h2 id="script">&quot;&gt;&lt;script&gt;</h2>')
    })
  })

  describe('HTML escaping', () => {
    it('escapes & < > " in text nodes', () => {
      expect(renderTipTap(p(text('<script>alert("xss")</script>')))).toBe(
        '<p>&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;</p>',
      )
    })

    it('escapes & in text', () => {
      expect(renderTipTap(p(text('A & B')))).toBe('<p>A &amp; B</p>')
    })

    it('escapes href in link marks', () => {
      const node = { type: 'text', text: 'click', marks: [{ type: 'link', attrs: { href: '"><script>' } }] }
      const result = renderTipTap(node)
      expect(result).not.toContain('<script>')
    })
  })

  describe('text marks', () => {
    it('wraps bold text in <strong>', () => {
      expect(renderTipTap(text('hi', bold))).toBe('<strong>hi</strong>')
    })

    it('wraps italic text in <em>', () => {
      expect(renderTipTap(text('hi', italic))).toBe('<em>hi</em>')
    })

    it('wraps code text in <code>', () => {
      expect(renderTipTap(text('x', code))).toBe('<code>x</code>')
    })

    it('wraps strike text in <s>', () => {
      expect(renderTipTap(text('hi', strike))).toBe('<s>hi</s>')
    })

    it('stacks marks in order: bold then italic', () => {
      // marks are applied left to right, so bold first then italic wraps it
      expect(renderTipTap(text('hi', bold, italic))).toBe('<em><strong>hi</strong></em>')
    })

    it('renders a link with href', () => {
      const node = { type: 'text', text: 'click', marks: [{ type: 'link', attrs: { href: '/page' } }] }
      expect(renderTipTap(node)).toBe('<a href="/page">click</a>')
    })

    it('renders a link with target=_blank and rel', () => {
      const node = { type: 'text', text: 'click', marks: [{ type: 'link', attrs: { href: '/page', target: '_blank' } }] }
      const result = renderTipTap(node)
      expect(result).toContain('rel="noopener noreferrer"')
      expect(result).toContain('target="_blank"')
    })

    it('keeps nofollow and sponsored, and nothing else a stored rel says', () => {
      const node = { type: 'text', text: 'deal', marks: [{ type: 'link', attrs: { href: 'https://shop.example', rel: 'Sponsored NOFOLLOW opener" onclick="x', target: '_blank' } }] }
      expect(renderTipTap(node)).toBe('<a href="https://shop.example" target="_blank" rel="nofollow sponsored noopener noreferrer">deal</a>')
    })

    it('marks a button link with its class, and ignores any other class', () => {
      const button = { type: 'text', text: 'Book', marks: [{ type: 'link', attrs: { href: '/book', class: 'nux-button' } }] }
      expect(renderTipTap(button)).toBe('<a href="/book" class="nux-button">Book</a>')
      const other = { type: 'text', text: 'Book', marks: [{ type: 'link', attrs: { href: '/book', class: 'evil" onclick="x' } }] }
      expect(renderTipTap(other)).toBe('<a href="/book">Book</a>')
    })

    it('renders highlight with color', () => {
      const node = { type: 'text', text: 'hi', marks: [{ type: 'highlight', attrs: { color: '#ff0' } }] }
      expect(renderTipTap(node)).toBe('<mark style="background-color:#ff0">hi</mark>')
    })

    it('renders highlight without color', () => {
      const node = { type: 'text', text: 'hi', marks: [{ type: 'highlight' }] }
      expect(renderTipTap(node)).toBe('<mark>hi</mark>')
    })

    it('renders textStyle with color', () => {
      const node = { type: 'text', text: 'hi', marks: [{ type: 'textStyle', attrs: { color: '#f00' } }] }
      expect(renderTipTap(node)).toBe('<span style="color:#f00;">hi</span>')
    })

    it('returns plain text for unknown mark types', () => {
      const node = { type: 'text', text: 'hi', marks: [{ type: 'unknown-mark' }] }
      expect(renderTipTap(node)).toBe('hi')
    })
  })

  describe('structural nodes', () => {
    it('renders hardBreak as <br>', () => {
      expect(renderTipTap({ type: 'hardBreak' })).toBe('<br>')
    })

    it('renders horizontalRule as <hr>', () => {
      expect(renderTipTap({ type: 'horizontalRule' })).toBe('<hr>')
    })

    it('renders blockquote', () => {
      expect(renderTipTap({ type: 'blockquote', content: [p(text('quote'))] }))
        .toBe('<blockquote><p>quote</p></blockquote>')
    })
  })

  describe('lists', () => {
    it('renders a bullet list', () => {
      expect(renderTipTap(ul(li(p(text('A'))), li(p(text('B'))))))
        .toBe('<ul><li><p>A</p></li><li><p>B</p></li></ul>')
    })

    it('renders an ordered list starting at 1 without start attr', () => {
      const result = renderTipTap(ol(1, li(p(text('A')))))
      expect(result).toBe('<ol><li><p>A</p></li></ol>')
    })

    it('renders an ordered list with non-1 start', () => {
      const result = renderTipTap(ol(5, li(p(text('A')))))
      expect(result).toBe('<ol start="5"><li><p>A</p></li></ol>')
    })
  })

  describe('code block', () => {
    it('renders a code block without language', () => {
      const node = { type: 'codeBlock', content: [{ type: 'text', text: 'const x = 1' }] }
      expect(renderTipTap(node)).toBe('<pre><code>const x = 1</code></pre>')
    })

    it('renders a code block with language class', () => {
      const node = { type: 'codeBlock', attrs: { language: 'ts' }, content: [{ type: 'text', text: 'let x' }] }
      expect(renderTipTap(node)).toBe('<pre><code class="language-ts">let x</code></pre>')
    })

    it('escapes HTML inside code blocks', () => {
      const node = { type: 'codeBlock', content: [{ type: 'text', text: '<b>bold</b>' }] }
      expect(renderTipTap(node)).toContain('&lt;b&gt;')
    })
  })

  describe('image', () => {
    it('renders an image with src and lazy loading', () => {
      const node = { type: 'image', attrs: { src: '/img.png', alt: 'A photo' } }
      expect(renderTipTap(node)).toBe('<img src="/img.png" alt="A photo" loading="lazy">')
    })

    it('renders an image with width and height', () => {
      const node = { type: 'image', attrs: { src: '/img.png', width: '800', height: '600' } }
      const result = renderTipTap(node)
      expect(result).toContain('width="800"')
      expect(result).toContain('height="600"')
    })

    it('omits alt when not provided', () => {
      const node = { type: 'image', attrs: { src: '/img.png' } }
      expect(renderTipTap(node)).not.toContain('alt=')
    })
  })

  describe('table', () => {
    it('renders a simple table', () => {
      const node = {
        type: 'table',
        content: [{
          type: 'tableBody',
          content: [{
            type: 'tableRow',
            content: [
              { type: 'tableCell', content: [p(text('A'))] },
              { type: 'tableHeader', content: [p(text('B'))] },
            ],
          }],
        }],
      }
      const result = renderTipTap(node)
      expect(result).toContain('<table>')
      expect(result).toContain('<tbody>')
      expect(result).toContain('<tr>')
      expect(result).toContain('<td><p>A</p></td>')
      expect(result).toContain('<th><p>B</p></th>')
    })

    it('renders colspan and rowspan attributes', () => {
      const cell = { type: 'tableCell', attrs: { colspan: 2, rowspan: 3 }, content: [p(text('X'))] }
      const result = renderTipTap(cell)
      expect(result).toContain('colspan="2"')
      expect(result).toContain('rowspan="3"')
    })

    it('omits colspan/rowspan when value is 1', () => {
      const cell = { type: 'tableCell', attrs: { colspan: 1, rowspan: 1 }, content: [p(text('X'))] }
      const result = renderTipTap(cell)
      expect(result).not.toContain('colspan')
      expect(result).not.toContain('rowspan')
    })
  })

  describe('task list', () => {
    it('renders an unchecked task item', () => {
      const node = { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [p(text('Todo'))] }] }
      const result = renderTipTap(node)
      expect(result).toContain('class="nux-task-list"')
      expect(result).toContain('class="nux-task-item"')
      expect(result).toContain('type="checkbox" disabled')
      expect(result).not.toContain('checked')
    })

    it('renders a checked task item', () => {
      const node = { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [p(text('Done'))] }] }
      expect(renderTipTap(node)).toContain('disabled checked')
    })
  })

  describe('unknown node types', () => {
    it('falls through to rendering children for unknown types', () => {
      const node = { type: 'custom-widget', content: [p(text('inner'))] }
      expect(renderTipTap(node)).toBe('<p>inner</p>')
    })
  })

  describe('text alignment', () => {
    it('adds text-align style for centered or right-aligned paragraphs and headings', () => {
      expect(renderTipTap({ type: 'paragraph', attrs: { textAlign: 'center' }, content: [text('Centered')] }))
        .toBe('<p style="text-align:center">Centered</p>')
      expect(renderTipTap({ type: 'heading', attrs: { level: 2, textAlign: 'right' }, content: [text('Right')] }))
        .toBe('<h2 id="right" style="text-align:right">Right</h2>')
    })

    it('ignores invalid or default left alignment values', () => {
      expect(renderTipTap({ type: 'paragraph', attrs: { textAlign: 'left' }, content: [text('Left')] }))
        .toBe('<p>Left</p>')
      expect(renderTipTap({ type: 'paragraph', attrs: { textAlign: 'center;color:red' }, content: [text('Safe')] }))
        .toBe('<p>Safe</p>')
    })
  })

  describe('image caption, size and alignment', () => {
    it('wraps image in figure when caption, size, or non-center alignment is set', () => {
      const html = renderTipTap({
        type: 'image',
        attrs: { src: '/photo.jpg', alt: 'Studio', caption: 'Our studio', size: 'md', align: 'left' },
      })
      expect(html).toContain('<figure class="nux-image nux-image--size-md nux-image--align-left">')
      expect(html).toContain('<img src="/photo.jpg" alt="Studio" loading="lazy">')
      expect(html).toContain('<figcaption>Our studio</figcaption></figure>')
    })

    it('escapes HTML in image captions', () => {
      const html = renderTipTap({
        type: 'image',
        attrs: { src: '/photo.jpg', caption: '<script>x</script>' },
      })
      expect(html).toContain('<figcaption>&lt;script&gt;x&lt;/script&gt;</figcaption>')
      expect(html).not.toContain('<script>')
    })
  })

  describe('audio, direct video, and embed nodes', () => {
    it('renders self-hosted direct video files with <video>', () => {
      const html = renderTipTap({
        type: 'video',
        attrs: { url: '/_nuxflow/media/clip.mp4', caption: 'Demo clip', aspectRatio: '16:9' },
      })
      expect(html).toContain('<video src="/_nuxflow/media/clip.mp4" controls preload="metadata"')
      expect(html).toContain('<figcaption>Demo clip</figcaption>')
    })

    it('renders audio node with title and caption', () => {
      const html = renderTipTap({
        type: 'audio',
        attrs: { src: '/_nuxflow/media/ep1.mp3', title: 'Episode 1', caption: 'Intro' },
      })
      expect(html).toContain('<figure class="nux-audio">')
      expect(html).toContain('<div class="nux-audio-title">Episode 1</div>')
      expect(html).toContain('<audio controls preload="metadata" src="/_nuxflow/media/ep1.mp3"></audio>')
      expect(html).toContain('<figcaption>Intro</figcaption>')
    })

    it('drops audio node with unsafe javascript: src', () => {
      expect(renderTipTap({ type: 'audio', attrs: { src: 'javascript:alert(1)' } })).toBe('')
    })

    it('renders a safe https embed as a link that loads it on press, not as an iframe', () => {
      const html = renderTipTap({
        type: 'embed',
        attrs: { url: 'https://open.spotify.com/embed/track/abc', title: 'Track', height: 352 },
      })
      expect(html).toContain('<figure class="nux-embed">')
      expect(html).not.toContain('<iframe')
      expect(html).toContain('data-nuxflow-embed="https://open.spotify.com/embed/track/abc"')
      expect(html).toContain('<a href="https://open.spotify.com/embed/track/abc" target="_blank" rel="noopener noreferrer">Show content</a>')
      expect(html).toContain('Loads open.spotify.com, which may store cookies on your device.')
      expect(html).toContain('height:352px')
      expect(html).toContain(' data-sandbox>')
      expect(html).toContain('<figcaption>Track</figcaption>')
    })

    it('drops embed node with non-https or private URL', () => {
      expect(renderTipTap({ type: 'embed', attrs: { url: 'http://example.com/x' } })).toBe('')
      expect(renderTipTap({ type: 'embed', attrs: { url: 'https://localhost/x' } })).toBe('')
    })
  })
})

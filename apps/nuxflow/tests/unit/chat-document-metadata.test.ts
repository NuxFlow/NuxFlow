import { describe, it, expect } from 'vitest'
import { stripDocumentMetadata } from '../../shared/lib/chatbot'

describe('stripDocumentMetadata (QA GAP-017)', () => {
  it('drops the title and Metadata list toMarkdown() puts before a PDF', () => {
    const md = '# menu.pdf\n## Metadata\n- PDFFormatVersion=1.7\n- Author=Matt\n- Producer=Word\n## Contents\n### Page 1\nSoup of the day £5'
    expect(stripDocumentMetadata(md, 'menu.pdf')).toBe('### Page 1\nSoup of the day £5')
  })

  it('leaves text without that header alone', () => {
    expect(stripDocumentMetadata('# Our prices\n\nTea £2', 'prices.docx')).toBe('# Our prices\n\nTea £2')
  })
})

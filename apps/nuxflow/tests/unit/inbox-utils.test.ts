import { describe, it, expect } from 'vitest'
import { bytesToBase64 } from '../../server/utils/buffer'
import { validateOutboundAttachments, textToEmailHtml } from '../../server/utils/inbox'

describe('inbox outbound helpers', () => {
  it('encodes bytes to base64 cleanly', () => {
    const bytes = new TextEncoder().encode('Hello NuxFlow!')
    expect(bytesToBase64(bytes)).toBe('SGVsbG8gTnV4RmxvdyE=')
  })

  it('renders plain text paragraphs as escaped HTML', () => {
    expect(textToEmailHtml('Hello <world>\nline 2\n\nSecond')).toBe('<p>Hello &lt;world&gt;<br>line 2</p><p>Second</p>')
  })

  it('sanitizes attachment filenames and enforces count and total size limits', () => {
    const ok = validateOutboundAttachments([
      { filename: '../secret/report.pdf', type: 'application/pdf', data: new Uint8Array([1, 2, 3]) },
    ])
    expect(ok).toHaveLength(1)
    expect(ok[0]!.filename).toBe('.._secret_report.pdf')

    const tooMany = Array.from({ length: 6 }, (_, i) => ({
      filename: `f${i}.txt`,
      type: 'text/plain',
      data: new Uint8Array([65]),
    }))
    expect(() => validateOutboundAttachments(tooMany)).toThrow()

    const tooBig = [{ filename: 'huge.bin', type: 'application/octet-stream', data: new Uint8Array(10 * 1024 * 1024 + 1) }]
    expect(() => validateOutboundAttachments(tooBig)).toThrow()
  })
})

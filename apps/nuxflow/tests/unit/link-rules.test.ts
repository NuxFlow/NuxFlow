import { describe, it, expect } from 'vitest'
import { linkUrlProblem, newTabAttrs } from '../../../../packages/canvas/src/utils/links'

describe('linkUrlProblem', () => {
  it('takes site paths, sections, web addresses, mailto: and tel:', () => {
    for (const ok of ['/', '/about', '#contact', 'https://example.com', 'http://x.test/a?b=1', 'mailto:hi@example.com', 'tel:+441234567890', '']) {
      expect(linkUrlProblem(ok), ok).toBeNull()
    }
  })

  it('refuses scripts, protocol-relative links, words and unfinished addresses', () => {
    for (const bad of ['javascript:alert(1)', '//evil.example', 'about us', 'https://', 'mailto:', 'data:text/html,x']) {
      expect(linkUrlProblem(bad), bad).toBeTruthy()
    }
  })
})

describe('newTabAttrs', () => {
  it('adds target and rel only when the link opens in a new tab', () => {
    expect(newTabAttrs(true)).toEqual({ target: '_blank', rel: 'noopener noreferrer' })
    expect(newTabAttrs(false)).toEqual({})
    expect(newTabAttrs(undefined)).toEqual({})
  })
})

import { describe, it, expect } from 'vitest'
import { canonicalDomainPairKey } from '../../shared/lib/domain'
import { isSignInPath, statusPageHtml } from '../../server/utils/status-page'

describe('canonicalDomainPairKey()', () => {
  it('pairs apex and www domains together', () => {
    expect(canonicalDomainPairKey('example.com')).toBe('example.com')
    expect(canonicalDomainPairKey('www.example.com')).toBe('example.com')
    expect(canonicalDomainPairKey('WWW.Example.COM.')).toBe('example.com')
    expect(canonicalDomainPairKey('www.example.co.uk')).toBe('example.co.uk')
    expect(canonicalDomainPairKey('example.co.uk')).toBe('example.co.uk')
  })

  it('keeps non-www subdomains and 2-label www.tld distinct', () => {
    expect(canonicalDomainPairKey('blog.example.com')).toBe('blog.example.com')
    expect(canonicalDomainPairKey('www.com')).toBe('www.com')
  })
})

describe('statusPageHtml() and isSignInPath()', () => {
  it('renders platform branding and safe support links', () => {
    const html = statusPageHtml({
      icon: '🚫',
      title: 'Site suspended',
      message: 'Contact support.',
      siteName: 'Acme <Site>',
      platformName: 'NuxFlow Cloud',
      supportEmail: 'help@nuxflow.test',
      supportUrl: 'https://nuxflow.test/support',
    })
    expect(html).toContain('Acme &lt;Site&gt;')
    expect(html).toContain('NuxFlow Cloud')
    expect(html).toContain('mailto:help@nuxflow.test')
    expect(html).toContain('https://nuxflow.test/support')
  })

  it('drops unsafe javascript: supportUrl', () => {
    const html = statusPageHtml({
      icon: '🔧',
      title: 'Maintenance',
      message: 'Back soon.',
      supportUrl: 'javascript:alert(1)',
    })
    expect(html).not.toContain('javascript:')
  })

  it('keeps impersonation routes accessible on suspended sites', () => {
    expect(isSignInPath('/_nuxflow/auth/impersonate')).toBe(true)
    expect(isSignInPath('/_nuxflow/auth/exit-impersonation')).toBe(true)
  })
})

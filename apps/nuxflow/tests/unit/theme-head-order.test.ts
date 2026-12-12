import { describe, it, expect } from 'vitest'
import { themeInsertIndex } from '../../server/utils/theme-head-order'

describe('themeInsertIndex', () => {
  it('puts theme CSS before the site\'s accent colour and fonts', () => {
    const head = ['<link rel="preconnect">', '<style data-nuxflow-on-primary>a</style>', '<style data-nuxflow-appearance>b</style>', '<script></script>']
    expect(themeInsertIndex(head)).toBe(1)
    expect(themeInsertIndex(['<style data-nuxflow-appearance>b</style>'])).toBe(0)
  })

  it('appends when the site has no appearance styles', () => {
    expect(themeInsertIndex(['<link>', '<meta>'])).toBe(2)
    expect(themeInsertIndex([])).toBe(0)
  })
})

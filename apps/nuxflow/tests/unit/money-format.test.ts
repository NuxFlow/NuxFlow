import { describe, expect, it } from 'vitest'
import { formatAmount } from '@nuxflow/canvas/money'
import { formatPrice } from '../../app/utils/format'

describe('formatAmount', () => {
  it('drops the decimals of whole amounts and keeps them otherwise', () => {
    expect(formatAmount(12, 'GBP', 'en')).toBe('£12')
    expect(formatAmount(12.5, 'GBP', 'en')).toBe('£12.50')
  })

  it('formats in the language it is given, not the viewer’s', () => {
    expect(formatAmount(12.5, 'EUR', 'de')).toBe('12,50 €')
  })

  it('accepts lower-case codes and falls back for unknown ones', () => {
    expect(formatAmount(3, 'usd', 'en')).toBe('$3')
    expect(formatAmount(3, 'NOT-A-CODE', 'en')).toBe('3 NOT-A-CODE')
  })
})

describe('formatPrice', () => {
  it('shows two decimals for part amounts (it used to print £12.5)', () => {
    expect(formatPrice(12.5, 'GBP')).toBe('£12.50')
  })
})

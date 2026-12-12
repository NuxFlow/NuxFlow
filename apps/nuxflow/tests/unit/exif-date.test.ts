import { describe, it, expect } from 'vitest'
import { formatExifDate } from '../../app/utils/format'

describe('formatExifDate (QA GAP-012)', () => {
  it('turns the camera\'s "2026:12:10 09:30:00" into a readable date, as recorded', () => {
    const out = formatExifDate('2026:12:10 09:30:00')
    expect(out).not.toContain('2026:12:10')
    expect(out).toContain('2026')
    expect(out).toMatch(/09:30|9:30/)
  })
  it('leaves something it can\'t read as it was', () => {
    expect(formatExifDate('sometime')).toBe('sometime')
    expect(formatExifDate(null)).toBe('')
  })
})

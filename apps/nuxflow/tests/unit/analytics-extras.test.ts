import { describe, it, expect } from 'vitest'
import {
  analyticsSql,
  browserFamily,
  formatDayInTimeZone,
  reportDays,
  sanitizeUtm,
} from '../../server/utils/analytics'

describe('analytics extras', () => {
  it('detects browser families from User-Agent strings', () => {
    expect(browserFamily('Mozilla/5.0 Chrome/124.0 Safari/537.36')).toBe('Chrome')
    expect(browserFamily('Mozilla/5.0 Chrome/124.0 Safari/537.36 Edg/124.0')).toBe('Edge')
    expect(browserFamily('Mozilla/5.0 AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15')).toBe('Safari')
    expect(browserFamily('Mozilla/5.0 Gecko/20100101 Firefox/126.0')).toBe('Firefox')
    expect(browserFamily('Mozilla/5.0 Chrome/124.0 OPR/110.0')).toBe('Opera')
    expect(browserFamily('')).toBe('Other')
  })

  it('sanitizes UTM values safely', () => {
    expect(sanitizeUtm('  spring_launch-2026! ')).toBe('spring_launch-2026')
    expect(sanitizeUtm('')).toBe('')
  })

  it('formats days in the site timezone rather than UTC', () => {
    // 2026-06-01T23:30:00Z is already 2026-06-02 in Asia/Tokyo (UTC+9)
    const instant = new Date('2026-06-01T23:30:00Z')
    expect(formatDayInTimeZone(instant, 'UTC')).toBe('2026-06-01')
    expect(formatDayInTimeZone(instant, 'Asia/Tokyo')).toBe('2026-06-02')

    const days = reportDays(7, instant, 'Asia/Tokyo')
    expect(days).toHaveLength(7)
    expect(days.at(-1)).toBe('2026-06-02')
  })

  it('builds SQL with live count, browsers, entry pages, UTM campaigns, and escaped filters', () => {
    const sql = analyticsSql('nuxflow_views', 'site-1', 30, {
      path: "/blog/it's-live",
      browser: 'Chrome',
      campaign: 'spring',
    })
    expect(sql.live).toContain("INTERVAL '5' MINUTE")
    expect(sql.entryPages).toContain("blob7 = '1'")
    expect(sql.browsers).toContain('blob6')
    expect(sql.campaigns).toContain('blob8 AS source')
    expect(sql.total).toContain("blob2 = '/blog/it\\'s-live'")
    expect(sql.total).toContain("blob6 = 'Chrome'")
    expect(sql.total).toContain("blob10 = 'spring'")
  })
})

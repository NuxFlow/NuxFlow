import { describe, expect, it } from 'vitest'
import { csvCell, csvRow, toCsv } from '../../shared/lib/csv'

describe('csvCell', () => {
  it('quotes every field and doubles quotes (RFC 4180)', () => {
    expect(csvCell('plain')).toBe('"plain"')
    expect(csvCell('a "b", c')).toBe('"a ""b"", c"')
    expect(csvCell('two\nlines')).toBe('"two\nlines"')
  })

  it('writes empty values as an empty field', () => {
    expect(csvCell(null)).toBe('""')
    expect(csvCell(undefined)).toBe('""')
    expect(csvCell(0)).toBe('"0"')
  })

  it('neutralises spreadsheet formulas', () => {
    for (const start of ['=', '+', '-', '@', '\t', '\r']) {
      expect(csvCell(`${start}SUM(A1)`)).toBe(`"'${start}SUM(A1)"`)
    }
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"')
  })
})

describe('toCsv', () => {
  it('joins rows with CRLF and ends with a line break', () => {
    expect(csvRow(['a', 1])).toBe('"a","1"')
    expect(toCsv([['a', 'b'], [1, null]])).toBe('"a","b"\r\n"1",""\r\n')
  })
})

// CSV writing, shared by every export (server routes and files built in the browser), so
// quoting and formula protection can't drift apart between them.

/** A cell starting with one of these is run as a formula by Excel/Sheets (CSV injection). */
const FORMULA_START = /^[=+\-@\t\r]/

/**
 * One CSV field: always quoted, quotes doubled (RFC 4180), and a leading formula character
 * neutralised with a `'` so the cell is read as text. Line breaks stay real line breaks
 * inside the quotes, which spreadsheet apps read as a multi-line cell.
 */
export function csvCell(value: unknown): string {
  let text = value === null || value === undefined ? '' : String(value)
  if (FORMULA_START.test(text)) text = `'${text}`
  return `"${text.replace(/"/g, '""')}"`
}

/** One CSV line from a row of values (no line ending). */
export function csvRow(values: readonly unknown[]): string {
  return values.map(csvCell).join(',')
}

/** A whole CSV document: one line per row, CRLF line endings, ending with a line break. */
export function toCsv(rows: readonly (readonly unknown[])[]): string {
  return rows.map(r => `${csvRow(r)}\r\n`).join('')
}

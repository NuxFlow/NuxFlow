/**
 * Reads a pasted or uploaded list of people for Admin → Mailing list → Add people (QA GAP-014):
 * one person per line, as exported by most list providers — `email`, `email,name`,
 * `name,email`, or a CSV with a header row and more columns. The cell with an "@" is the
 * address; the first other non-empty cell is the name. Lines with no address (a header) are
 * skipped. Quotes around cells are removed; quoted commas are kept inside the cell.
 */
export interface ImportedPerson { email: string; name: string | null }

export function parsePeopleList(text: string): ImportedPerson[] {
  const people: ImportedPerson[] = []
  for (const line of text.split(/\r?\n/)) {
    const cells = splitCells(line).map(c => c.trim()).filter(Boolean)
    const email = cells.find(c => /^[^\s@]+@[^\s@]+$/.test(c))
    if (!email) continue
    const name = cells.find(c => c !== email && !c.includes('@')) ?? null
    people.push({ email: email.toLowerCase(), name })
  }
  return people
}

function splitCells(line: string): string[] {
  const sep = line.includes('\t') ? '\t' : line.includes(';') && !line.includes(',') ? ';' : ','
  const cells: string[] = []
  let cur = ''
  let quoted = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (ch === '"') {
      if (quoted && line[i + 1] === '"') {
        cur += '"'
        i++
      }
      else quoted = !quoted
    }
    else if (ch === sep && !quoted) {
      cells.push(cur)
      cur = ''
    }
    else cur += ch
  }
  cells.push(cur)
  return cells
}

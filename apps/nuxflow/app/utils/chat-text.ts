// The chatbot's replies are shown as text, never HTML (they come from a model that has read
// visitor input). Models still write a little Markdown, which showed as raw `**bold**`
// (QA GAP-017), so the few marks they use are turned into plain segments here: **bold** and
// __bold__ become bold, `### Heading` a bold line, `* item`/`- item` a bullet, `code` loses
// its backticks. Everything stays text: the template renders segments with {{ }}.

export interface ChatSegment { text: string; bold: boolean }

export function chatSegments(text: string): ChatSegment[] {
  const lines = text.split('\n').map((line) => {
    const heading = line.match(/^ {0,3}#{1,6} +(\S.*)$/)
    if (heading) return `**${heading[1]!.replace(/\*\*/g, '')}**`
    return line.replace(/^(\s*)[*+-]\s+/, '$1• ')
  })
  const joined = lines.join('\n').replace(/`([^`\n]+)`/g, '$1')
  const segments: ChatSegment[] = []
  const re = /\*\*([^*\n]+)\*\*|__([^_\n]+)__/g
  let last = 0
  for (const m of joined.matchAll(re)) {
    if (m.index! > last) segments.push({ text: joined.slice(last, m.index), bold: false })
    segments.push({ text: m[1] ?? m[2] ?? '', bold: true })
    last = m.index! + m[0].length
  }
  if (last < joined.length) segments.push({ text: joined.slice(last), bold: false })
  return segments
}

// QA BUG-006: an image once vanished from a post with nobody removing it, and the next
// autosave stored the post without it. Autosave now never stores a body with fewer
// pictures, videos or sound clips than the last saved one; a press of Save still does.

const MEDIA_NODE_TYPES = new Set(['image', 'video', 'audio'])

/** How many image/video/audio nodes a TipTap document (or a Canvas page's blocks) holds. */
export function countMediaNodes(content: unknown): number {
  if (!content || typeof content !== 'object') return 0
  const node = content as { type?: unknown; content?: unknown; blocks?: unknown }
  if (node.type === 'canvas') return 0 // Canvas blocks are props, never removed by typing
  let count = typeof node.type === 'string' && MEDIA_NODE_TYPES.has(node.type) ? 1 : 0
  if (Array.isArray(node.content)) for (const child of node.content) count += countMediaNodes(child)
  return count
}

/** True when an autosave would drop media the last save had. */
export function autosaveWouldDropMedia(next: unknown, lastSaved: unknown): boolean {
  return countMediaNodes(next) < countMediaNodes(lastSaved)
}

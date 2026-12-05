/** GET /_nuxflow/link-ideas (server/utils/link-ideas.ts), read by EditorLinkIdeas. */
export interface LinkIdeaItem {
  id: string
  title: string
  path: string
  /** Text pieces; `mark` pieces are the matched words. Render as text, never HTML. */
  snippet: { text: string; mark: boolean }[]
}

export interface LinkIdeasResponse {
  topic: string
  linkTo: LinkIdeaItem[]
  linkFrom: LinkIdeaItem[]
}

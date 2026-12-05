// AI assistants that send visitors to a site, for Admin → Analytics ("are AI tools sending
// me visitors?"). Import-free. Matched on the referrer host (www. already stripped, see
// referrerHost()) and on utm_source, because some assistants (ChatGPT especially) send no
// referrer but tag their links ?utm_source=chatgpt.com. Review with KNOWN_CRAWLERS (seo.ts).

const ASSISTANT_HOSTS: Record<string, string> = {
  'chatgpt.com': 'ChatGPT',
  'chat.openai.com': 'ChatGPT',
  'perplexity.ai': 'Perplexity',
  'claude.ai': 'Claude',
  'gemini.google.com': 'Gemini',
  'bard.google.com': 'Gemini',
  'copilot.microsoft.com': 'Copilot',
  'copilot.cloud.microsoft': 'Copilot',
  'copilot.com': 'Copilot',
  'chat.mistral.ai': 'Le Chat',
  'chat.deepseek.com': 'DeepSeek',
  'grok.com': 'Grok',
  'meta.ai': 'Meta AI',
  'duck.ai': 'Duck.ai',
  'you.com': 'You.com',
  'phind.com': 'Phind',
  'poe.com': 'Poe',
}

/** utm_source values that aren't a host above. */
const ASSISTANT_SOURCES: Record<string, string> = {
  chatgpt: 'ChatGPT',
  perplexity: 'Perplexity',
  claude: 'Claude',
  gemini: 'Gemini',
  copilot: 'Copilot',
}

/** Every referrer host counted as an AI assistant. */
export const AI_REFERRER_HOSTS: readonly string[] = Object.keys(ASSISTANT_HOSTS)
/** Every utm_source counted as an AI assistant (hosts and plain names). */
export const AI_UTM_SOURCES: readonly string[] = [...AI_REFERRER_HOSTS, ...Object.keys(ASSISTANT_SOURCES)]

/** The assistant a visit came from, by referrer host first, then utm_source; null if none. */
export function aiAssistantFor(referrerHost: string, utmSource: string): string | null {
  const host = referrerHost.toLowerCase()
  const source = utmSource.toLowerCase()
  return ASSISTANT_HOSTS[host] ?? ASSISTANT_HOSTS[source] ?? ASSISTANT_SOURCES[source] ?? null
}

/** Rows of (referrer host, utm_source, views) folded into views per assistant, most first. */
export function groupAiReferrals(rows: { host: string; source: string; views: number }[]): { name: string; views: number }[] {
  const byName = new Map<string, number>()
  for (const r of rows) {
    const name = aiAssistantFor(r.host, r.source)
    if (name && r.views > 0) byName.set(name, (byName.get(name) ?? 0) + r.views)
  }
  return [...byName].map(([name, views]) => ({ name, views })).sort((a, b) => b.views - a.views || a.name.localeCompare(b.name))
}

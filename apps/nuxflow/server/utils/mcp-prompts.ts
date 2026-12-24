import type { Role } from '@nuxflow/db/roles'
import { getSiteInfo } from './site-info'
import { hasApiKeyScope, type ApiKeyScope } from './permissions'
import { apiKeyRoleAtLeast, type McpToolContext } from './mcp-common'

// MCP prompts (plan 25, C5): ready-made requests a person picks in their AI app ("Write a
// post", "Fix SEO problems"…). Each is only text that walks the agent through the right
// tools in the right order, with the house rules where they matter — it can't do anything
// the key or connection couldn't do anyway. A prompt is listed only when the caller's role
// and scopes allow the tools it uses, so nobody is offered a job that ends in refusals.

export interface McpPromptArgument {
  name: string
  description: string
  required?: boolean
}

interface McpPromptDef {
  title: string
  description: string
  arguments: McpPromptArgument[]
  minRole: Role
  scopes: ApiKeyScope[]
  text: (args: Record<string, string>, site: { name: string }) => string
}

const DRAFTS_ONLY = 'Save it as a draft (never publish). End by giving me the admin link to review it, and a preview link from create_preview_link.'

const PROMPTS: Record<string, McpPromptDef> = {
  'write-post': {
    title: 'Write a post',
    description: 'Write a blog post in the site\'s own voice and save it as a draft, with tags and search text.',
    arguments: [
      { name: 'topic', description: 'What the post is about', required: true },
      { name: 'notes', description: 'Anything it must include, the length, or who it is for' },
    ],
    minRole: 'author',
    scopes: ['read:content', 'write:content'],
    text: (a, site) => [
      `Write a blog post for ${site.name} about: ${a.topic}`,
      a.notes ? `Notes: ${a.notes}` : '',
      '',
      '1. Read the resource nuxflow://site/profile for the site\'s name, language, business and description, and read two or three recent posts (list_content with type "post", then get_content) so the post matches how the site already writes.',
      '2. Write it in the site\'s language, in plain, friendly sentences, with short paragraphs and a few subheadings. Don\'t invent facts, prices, dates or quotes about the business; leave a clear [CHECK: …] note where the person must fill something in.',
      '3. Create it with create_content (type "post", Markdown is fine), with an excerpt, a search title under 60 characters and a search description under 155.',
      '4. Pick fitting categories/tags from list_taxonomies and set them with set_content_terms. Don\'t make new ones unless nothing fits.',
      `5. ${DRAFTS_ONLY}`,
    ].filter(Boolean).join('\n'),
  },
  'fix-seo': {
    title: 'Fix SEO problems',
    description: 'Run the SEO audit and fix the worst problems on pages (titles, descriptions, alt text), ready for a person to approve.',
    arguments: [
      { name: 'limit', description: 'How many pages to fix at most (default 5)' },
    ],
    minRole: 'editor',
    scopes: ['read:content', 'write:content'],
    text: a => [
      `Fix the most important SEO problems on this site, on at most ${Number(a.limit) > 0 ? Math.min(25, Math.floor(Number(a.limit))) : 5} pages.`,
      '',
      '1. Run get_seo_audit. Start with errors, then warnings; skip anything you can\'t fix by changing text (a person handles broken links to other sites, missing pages and settings).',
      '2. For each page: get_content, then update_content with expectedVersion and a changeSummary naming the problem fixed. Write titles under 60 characters and descriptions under 155 that say what the page really offers, in the page\'s language. Never stuff keywords.',
      '3. For images missing alt text on those pages, use update_media with a short description of what the image shows.',
      '4. Changes to live pages go into working copies: that is expected. Finish with a list of each page, what you changed, and its admin link, so the person can review and click Update.',
    ].join('\n'),
  },
  'edit-page': {
    title: 'Change a page',
    description: 'Make a change to one page, keeping everything else as it is.',
    arguments: [
      { name: 'page', description: 'The page\'s address, slug or title', required: true },
      { name: 'change', description: 'What to change', required: true },
    ],
    minRole: 'author',
    scopes: ['read:content', 'write:content'],
    text: a => [
      `On the page "${a.page}", make this change: ${a.change}`,
      '',
      '1. Find the page (get_content by slug, or list_content / search_content).',
      '2. If it is a Canvas page, read it with get_canvas_page and change only the blocks that need it with edit_canvas_page. Otherwise use update_content with only the fields that change. Always send expectedVersion.',
      '3. Leave everything you weren\'t asked to change exactly as it is. Read any "Adjusted" lines in the reply and tell me about them.',
      '4. A live page\'s change goes into its working copy. Give me a preview link (create_preview_link) and the admin link to publish it.',
    ].join('\n'),
  },
  'add-alt-text': {
    title: 'Describe images missing alt text',
    description: 'Write alt text for images in the media library that have none, for visitors who use screen readers.',
    arguments: [
      { name: 'limit', description: 'How many images at most (default 20)' },
    ],
    minRole: 'author',
    scopes: ['read:content', 'write:content'],
    text: a => [
      `Write alt text for up to ${Number(a.limit) > 0 ? Math.min(100, Math.floor(Number(a.limit))) : 20} images in the media library that have none.`,
      '',
      '1. list_media with missingAltText: true.',
      '2. Look at each image (its url). Write one plain sentence, under 125 characters, saying what it shows and why it matters on a website like this one; no "image of". If you can\'t see an image, skip it rather than guess from the file name.',
      '3. Save each with update_media. Finish with how many you described and which you skipped.',
    ].join('\n'),
  },
  'update-hours': {
    title: 'Change opening hours',
    description: 'Change the business\'s opening hours or add special dates (closures, holidays).',
    arguments: [
      { name: 'change', description: 'e.g. "closed 24–26 December" or "open until 8pm on Fridays from now on"', required: true },
    ],
    minRole: 'admin',
    scopes: ['read:content', 'manage:settings'],
    text: a => [
      `Change the opening hours: ${a.change}`,
      '',
      '1. Read them with get_business_details (note the site\'s time zone).',
      '2. Work out exactly what changes and tell me in one or two lines before saving: the days or dates, open and close times.',
      '3. Save with update_business_details, sending only what changes (one-off dates go in exceptions). It goes live at once, so confirm what the site now shows.',
    ].join('\n'),
  },
  'what-changed': {
    title: 'What changed on the site',
    description: 'A short report of who changed what recently, and how visits went.',
    arguments: [
      { name: 'days', description: 'How many days back (default 7)' },
    ],
    minRole: 'admin',
    scopes: ['read:content'],
    text: (a) => {
      const days = Number(a.days) > 0 ? Math.min(365, Math.floor(Number(a.days))) : 7
      return [
        `Tell me what has changed on this site in the last ${days} days.`,
        '',
        `1. get_audit_log with days: ${days} (page through with offset if there's more). Group the changes by person and by kind (pages, settings, media, people…), and say which were AI-assisted.`,
        `2. get_analytics with days ${days <= 7 ? 7 : days <= 30 ? 30 : 90}: visitors and views, the top pages and where visitors came from.`,
        '3. get_site_checklist: anything broken or still to set up.',
        '4. Keep the report short and plain: what happened, anything that looks wrong, and up to three things worth doing next.',
      ].join('\n')
    },
  },
  'chatbot-gaps': {
    title: 'Fill the chatbot\'s gaps',
    description: 'Look at questions the website chatbot couldn\'t answer and draft answers for them.',
    arguments: [],
    minRole: 'admin',
    scopes: ['read:personal', 'write:content'],
    text: () => [
      'Help the website chatbot answer the questions it has been missing.',
      '',
      '1. list_chatbot_questions for the visitors\' questions it couldn\'t answer or whose answer was marked unhelpful.',
      '2. Group similar questions. For each group, find the answer in the site\'s own pages (search_content, get_content) or get_business_details. Don\'t make answers up: if the site doesn\'t say, list the question for me instead.',
      '3. Save each answer with save_chatbot_knowledge as a Q&A (it is saved switched off), with answersQuestion set so the question leaves the list.',
      '4. Finish with the answers you drafted, for me to read and switch on in Admin → Chatbot, and the questions only I can answer.',
    ].join('\n'),
  },
}

function usable(def: McpPromptDef, ctx: McpToolContext): boolean {
  return apiKeyRoleAtLeast(ctx.apiKeyRole, def.minRole) && def.scopes.every(s => hasApiKeyScope(ctx.event, s))
}

/** The prompts this caller can use, as prompts/list gives them. */
export function listMcpPrompts(ctx: McpToolContext) {
  return Object.entries(PROMPTS)
    .filter(([, def]) => usable(def, ctx))
    .map(([name, def]) => ({ name, title: def.title, description: def.description, arguments: def.arguments }))
}

export type McpPromptResult =
  | { description: string; messages: { role: 'user'; content: { type: 'text'; text: string } }[] }
  | { problem: string }

/** prompts/get: the prompt's text with the arguments filled in, or what's wrong. */
export async function getMcpPrompt(name: string, rawArgs: unknown, ctx: McpToolContext): Promise<McpPromptResult> {
  const def = Object.hasOwn(PROMPTS, name) ? PROMPTS[name] : undefined
  if (!def || !usable(def, ctx)) return { problem: `Unknown prompt: ${name.slice(0, 100)}` }
  const given = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs as Record<string, unknown> : {}
  const args: Record<string, string> = {}
  for (const a of def.arguments) {
    const v = given[a.name]
    const text = typeof v === 'string' || typeof v === 'number' ? String(v).trim().slice(0, 2000) : ''
    if (!text && a.required) return { problem: `The "${name}" prompt needs "${a.name}": ${a.description}.` }
    if (text) args[a.name] = text
  }
  const site = await getSiteInfo(ctx.event, ctx.siteId)
  return {
    description: def.description,
    messages: [{ role: 'user', content: { type: 'text', text: def.text(args, { name: site?.name || 'this site' }) } }],
  }
}

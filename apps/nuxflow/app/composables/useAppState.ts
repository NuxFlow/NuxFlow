import type { AssistantProposal } from '#shared/lib/assistant'

// Shared `useState` slots, each defined once so every reader and writer agrees on its key,
// type and default. (The signed-in user's slot is useSessionUserState() in useAuth.ts.)

/**
 * Whether the signed-in visitor has an active membership on this site, for menu items shown
 * only to members (useMenuForVisitor). Null until looked up; reset on sign-out.
 */
export function useMenuMembershipState() {
  return useState<boolean | null>('menu:member', () => null)
}

/** Whether this site still needs the setup wizard. Null until 00.setup-guard.global.ts has asked. */
export function useNeedsSetup() {
  return useState<boolean | null>('setup:needs-setup', () => null)
}

/**
 * A public path the page-view beacon must skip (an error page rendered by PublicContentPage),
 * read by app/plugins/page-views.client.ts.
 */
export function useUncountedViewPath() {
  return useState<string | null>('nuxflow:uncounted-view-path', () => null)
}

/**
 * The content type open in the admin editor (null elsewhere), set by the editor page and read
 * by the sidebar so that editing a post lights Posts: an item's URL doesn't name its type.
 */
export function useEditingContentType() {
  return useState<string | null>('admin:editing-content-type', () => null)
}

export interface ActiveLocale {
  locale: string
  slug: string
  rawSlug?: string
}

/** The current page's translations, set by the page and read by the header's language switcher. */
export function useActiveLocales() {
  return useState<ActiveLocale[]>('active-locales', () => [])
}

export interface AudioTrack {
  src: string
  title: string
  /** The page it's from, linked from the player. */
  link?: string
  /** "45:10", shown before the audio has loaded. */
  duration?: string
}

/**
 * What the site-wide audio player (PublicAudioPlayer, in the default layout) is playing. The
 * layout stays mounted as visitors move between pages, so the audio keeps going.
 */
export function useAudioTrack() {
  return useState<AudioTrack | null>('nuxflow:audio-track', () => null)
}

/**
 * How many Chat blocks are on the page now (PublicChatInline). While there is one, the
 * floating bubble stays hidden, so the page never shows two copies of the same chat.
 */
export function useInlineChatCount() {
  return useState<number>('nuxflow:inline-chats', () => 0)
}

/** One turn in the admin AI helper's conversation (AdminAssistantPanel). */
export interface AssistantTurn {
  role: 'user' | 'assistant'
  text: string
  proposals?: AssistantProposal[]
  sources?: string[]
  /** The question this answer is for (recorded with any change applied from it). */
  question?: string
  error?: boolean
}

/**
 * The admin AI helper: whether its panel is open and the conversation so far. Kept for the
 * browser tab only (never stored on the server), so it survives moving between admin pages.
 */
export function useAssistantState() {
  return useState('admin:assistant', () => ({ open: false, turns: [] as AssistantTurn[] }))
}

/** AI help applied in the content editor (a reworded field, a grammar fix, SEO text…). */
export interface EditorAiChange {
  kind: string
  summary: string
}

/**
 * AI suggestions the person has applied in the content editor since its last save. The
 * editor page sends them as `aiAssist` with the next save (so the audit log shows AI
 * helped) and clears them once saved. Filled through useNoteEditorAiChange().
 */
export function useEditorAiChanges() {
  return useState<EditorAiChange[]>('admin:editor-ai-changes', () => [])
}

/**
 * A function that records an applied AI suggestion for the content editor's next save.
 * Call this in setup (or a plugin) and keep the function: it's used from click handlers,
 * where useState() itself can't be reached.
 */
export function useNoteEditorAiChange(): (change: EditorAiChange) => void {
  const changes = useEditorAiChanges()
  return (change) => {
    // A handful is plenty for the log; the same change is listed once.
    if (changes.value.length < 20 && !changes.value.some(c => c.summary === change.summary)) changes.value.push(change)
  }
}

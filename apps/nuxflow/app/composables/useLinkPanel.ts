import type { Editor } from '@tiptap/vue-3'
import { linkUrlProblem } from '@nuxflow/canvas'
import type { ContentListResponse } from '#shared/lib/content-list-types'
import { LINK_BUTTON_CLASS, linkRel, linkRelTokens } from '#shared/lib/render-tiptap'

/** A page or post offered while typing in the link box. */
export interface LinkSuggestion {
  id: string
  title: string
  path: string
  type: string
}

/**
 * State/logic for the toolbar's inline link-insert panel. Replaces `window.prompt()`
 * (blocking, no validation, doesn't match the rest of the toolbar's chrome) with an inline
 * panel — same pattern as the grammar-check panel in `ContentEditor.client.vue`. Extracted
 * from that component so the TipTap setup/toolbar core isn't also carrying this panel's
 * own state machine.
 *
 * A link can be a site path (/about), a #section, a web address, mailto: or tel:. Typing
 * words instead (a page's name) lists matching pages and posts to pick from.
 */
export function useLinkPanel(editor: Ref<Editor | undefined>) {
  const showLinkPanel = ref(false)
  const linkUrlDraft = ref('')
  const linkUrlError = ref('')
  const linkNewTab = ref(false)
  // Google asks for these on paid and affiliate links (rel="sponsored") and on links you
  // don't vouch for (rel="nofollow").
  const linkNofollow = ref(false)
  const linkSponsored = ref(false)
  const linkButton = ref(false)
  const linkUrlInputRef = ref<HTMLInputElement | null>(null)
  const suggestions = ref<LinkSuggestion[]>([])

  /** Where the link under the cursor goes; empty when the cursor isn't on one. */
  const currentHref = computed(() =>
    editor.value?.isActive('link') ? String(editor.value.getAttributes('link').href ?? '') : '')

  function setLink() {
    if (!editor.value) return
    const attrs = editor.value.getAttributes('link')
    linkUrlDraft.value = (attrs.href as string | undefined) || ''
    linkNewTab.value = attrs.target === '_blank'
    const rel = linkRelTokens(attrs.rel)
    linkNofollow.value = rel.includes('nofollow')
    linkSponsored.value = rel.includes('sponsored')
    linkButton.value = attrs.class === LINK_BUTTON_CLASS
    linkUrlError.value = ''
    suggestions.value = []
    showLinkPanel.value = true
    nextTick(() => linkUrlInputRef.value?.focus())
  }

  // Words, not an address: look for pages and posts with that title (debounced).
  let timer: ReturnType<typeof setTimeout> | undefined
  let asked = 0
  watch(linkUrlDraft, (value) => {
    clearTimeout(timer)
    linkUrlError.value = ''
    const q = value.trim()
    if (q.length < 2 || /^(?:\/|#|[a-z][a-z0-9+.-]*:)/i.test(q)) {
      suggestions.value = []
      return
    }
    timer = setTimeout(async () => {
      const ask = ++asked
      const lists = await Promise.all(['page', 'post'].map(type =>
        $fetch<ContentListResponse>('/api/v1/content', { query: { type, q, limit: 5, sort: 'title' } }).catch(() => null)))
      if (ask !== asked) return
      suggestions.value = lists.flatMap(list => (list?.items ?? [])
        .filter(i => !i.sourceItemId && i.status !== 'archived' && !isArchivedCopy(i))
        .map(i => ({ id: i.id, title: i.title, path: i.slug === 'home' ? '/' : `/${i.slug}`, type: list!.type.name })))
        .slice(0, 8)
    }, 250)
  })

  function pickSuggestion(s: LinkSuggestion) {
    linkUrlDraft.value = s.path
    suggestions.value = []
    nextTick(() => linkUrlInputRef.value?.focus())
  }

  function confirmLink() {
    if (!editor.value) return
    const url = linkUrlDraft.value.trim()

    if (!url) {
      editor.value.chain().focus().extendMarkRange('link').unsetLink().run()
      showLinkPanel.value = false
      return
    }

    // Rejected here rather than silently stored — the previous window.prompt() version had
    // no such check.
    const problem = linkUrlProblem(url)
    if (problem) {
      linkUrlError.value = suggestions.value.length ? 'Pick one of the pages below, or type an address.' : problem
      return
    }

    editor.value.chain().focus().extendMarkRange('link')
      .setLink({
        href: url,
        target: linkNewTab.value ? '_blank' : null,
        rel: linkRel({ newTab: linkNewTab.value, nofollow: linkNofollow.value, sponsored: linkSponsored.value }),
        class: linkButton.value ? LINK_BUTTON_CLASS : null,
      })
      .run()
    showLinkPanel.value = false
    suggestions.value = []
  }

  function cancelLink() {
    showLinkPanel.value = false
    suggestions.value = []
    editor.value?.chain().focus().run()
  }

  return {
    showLinkPanel,
    currentHref,
    linkUrlDraft,
    linkUrlError,
    linkNewTab,
    linkNofollow,
    linkSponsored,
    linkButton,
    linkUrlInputRef,
    suggestions,
    pickSuggestion,
    setLink,
    confirmLink,
    cancelLink,
  }
}

/** A page a starter switch or restore set aside as "(Backup — …)" (QA GAP-004): never a link target. */
function isArchivedCopy(item: { slug: string; status: string }): boolean {
  return item.status !== 'published' && /-backup-\d/.test(item.slug)
}

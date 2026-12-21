import { contentSlugShapeProblem, normalizeContentSlug, slugify } from '#shared/lib/slug'
import type { ContentEditorForm, ContentEditorItem } from '~/utils/content-editor-form'

interface ContentAddressOptions {
  form: ContentEditorForm
  item: Ref<ContentEditorItem | null | undefined>
  isNew: Ref<boolean>
  savedStatus: Ref<string | null>
  /** The site's canonical address (`GET /api/public/site`), when it has one. */
  canonicalBase: Ref<string | null | undefined>
}

/** The content editor's Slug box: the address it makes, its checks and the copy button. */
export function useContentAddress(opts: ContentAddressOptions) {
  const { form, item, isNew } = opts
  const toast = useToast()

  // Shown under the slug field while it isn't a valid address (the server refuses it too).
  const slugProblem = computed(() => (form.slug ? contentSlugShapeProblem(form.slug) : null))

  // A new item's address follows its title until someone types an address of their own
  // (emptying the field hands it back to the title).
  const slugTypedByHand = ref(false)
  function onSlugInput(value: string) {
    slugTypedByHand.value = Boolean(value)
  }
  watch(() => form.title, (title) => {
    if (isNew.value && !slugTypedByHand.value) form.slug = slugify(title)
  })
  /** Tidied when you leave the field (spaces → dashes, lowercase), the rule the server applies. */
  function onSlugBlur() {
    form.slug = normalizeContentSlug(form.slug) || form.slug
  }

  const ready = ref(false)
  onMounted(() => { ready.value = true })
  // The page's full web address under the Slug box (audit F3). A translation lives at
  // /{language}/{original's slug}, whatever its own slug, so the server's path is used for it.
  const fullAddress = computed(() => {
    const slug = normalizeContentSlug(form.slug) || form.slug
    if (!slug && !item.value?.sourceItemId) return ''
    const path = item.value?.sourceItemId
      ? (item.value.publicPath ?? '')
      : (slug === 'home' ? '/' : `/${slug}`)
    if (!path) return ''
    // Only after mount: the site's details load in the browser, so the server has neither.
    if (!ready.value) return ''
    const base = (opts.canonicalBase.value || window.location.origin).replace(/\/$/, '')
    return `${base}${path}`
  })

  // Renaming a live page's address: the old one sends visitors on (redirectMovedPaths).
  const addressWillRedirect = computed(() => opts.savedStatus.value === 'published' && Boolean(item.value?.slug) && !item.value?.sourceItemId
    && (normalizeContentSlug(form.slug) || form.slug) !== item.value?.slug)

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(fullAddress.value)
      toast.add({ title: 'Address copied', color: 'success' })
    }
    catch {
      toast.add({ title: "Couldn't copy the address", color: 'error' })
    }
  }

  return { slugProblem, onSlugInput, onSlugBlur, fullAddress, addressWillRedirect, copyAddress }
}

import type { ContentListItem, ContentListResponse } from '#shared/lib/content-list-types'
import { ALL_CONTENT_TYPES, CONTENT_LIST_PAGE_SIZE, type ContentListSort } from '~/utils/content-list'

/**
 * The content list's filters and rows: the type, language, tag, words, status, author and
 * order (GET /api/v1/content), loaded 50 at a time with Load more.
 *
 * Synchronous on purpose (a composable can't call useFetch after an await of its own):
 * the page awaits `ready` so the first page is in the server-rendered HTML.
 */
export function useContentList() {
  const route = useRoute()
  const router = useRouter()

  // No type = every type ("All content" in the sidebar); ?type=page and so on narrows it.
  const typeSlug = computed(() => (route.query.type as string) || ALL_CONTENT_TYPES)
  const isAllTypes = computed(() => typeSlug.value === ALL_CONTENT_TYPES)
  function showType(slug: string) {
    router.push({ query: slug === ALL_CONTENT_TYPES ? {} : { type: slug } })
  }

  const selectedLocale = ref<string>('all')

  // ?term=<id>&termName=<label> — set by the term counts on Admin → Categories & tags.
  const termFilter = computed(() => (route.query.term as string | undefined) || undefined)
  const termFilterName = computed(() => (route.query.termName as string | undefined) || 'selected term')
  function clearTermFilter() {
    const { term: _term, termName: _termName, ...rest } = route.query
    router.replace({ query: rest })
  }

  // Find by title or address, waiting for a pause in typing.
  const search = ref(typeof route.query.q === 'string' ? route.query.q : '')
  const searchTerm = ref(search.value)
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  watch(search, (v) => {
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => { searchTerm.value = v.trim() }, 300)
  })

  // Kept in the address (?status=draft), so Back and a shared link keep it (QA GAP-004).
  const statusFilter = ref<string>(typeof route.query.status === 'string' && route.query.status ? route.query.status : 'all')
  watch(statusFilter, (v) => {
    if ((route.query.status ?? 'all') === v) return
    const { status: _status, ...rest } = route.query
    router.replace({ query: v === 'all' ? rest : { ...rest, status: v } })
  })
  // The Trash is its own view: trashed items never show under "Any status".
  const inTrash = computed(() => statusFilter.value === 'trashed')

  // Author: anyone, "Mine" (the signed-in person) or one person (?author=<user id>).
  const { user: sessionUser } = useUserSession()
  const authorFilter = ref<string>(typeof route.query.author === 'string' && route.query.author ? route.query.author : 'all')
  const authorId = computed(() => authorFilter.value === 'mine' ? (sessionUser.value?.id ?? '') : authorFilter.value === 'all' ? '' : authorFilter.value)

  const sort = ref<ContentListSort>('updated')

  const filtered = computed(() => Boolean(searchTerm.value) || statusFilter.value !== 'all' || authorFilter.value !== 'all' || Boolean(termFilter.value) || selectedLocale.value !== 'all')
  // "Clear the search" when nothing matches: every filter, not only the words typed.
  function clearFilters() {
    search.value = ''
    searchTerm.value = ''
    statusFilter.value = 'all'
    authorFilter.value = 'all'
    selectedLocale.value = 'all'
    if (termFilter.value) clearTermFilter()
  }

  function listQuery(n: number): Record<string, string> {
    const q: Record<string, string> = { type: typeSlug.value, page: String(n), limit: String(CONTENT_LIST_PAGE_SIZE), sort: sort.value }
    if (selectedLocale.value && selectedLocale.value !== 'all') q.locale = selectedLocale.value
    if (termFilter.value) q.term = termFilter.value
    if (searchTerm.value) q.q = searchTerm.value
    if (statusFilter.value !== 'all') q.status = statusFilter.value
    if (authorId.value) q.author = authorId.value
    return q
  }

  const request = useFetch<ContentListResponse>(
    () => '/api/v1/content',
    {
      query: computed(() => listQuery(1)),
      watch: [selectedLocale, typeSlug, termFilter, searchTerm, statusFilter, authorFilter, sort],
    },
  )
  const { data: items, refresh: refreshFirstPage, status: listStatus } = request

  // The first page, then each Load more added on.
  const page = ref(1)
  const accumulated = ref<ContentListItem[]>([])
  const hasMore = ref(false)
  const loadingMore = ref(false)
  watch(items, (val) => {
    accumulated.value = val?.items ?? []
    page.value = 1
    hasMore.value = (val?.items?.length ?? 0) === CONTENT_LIST_PAGE_SIZE
  }, { immediate: true })
  const total = computed(() => items.value?.total ?? accumulated.value.length)

  async function loadMore() {
    loadingMore.value = true
    try {
      const next = page.value + 1
      const res = await $fetch<ContentListResponse>('/api/v1/content', { query: listQuery(next) })
      accumulated.value = [...accumulated.value, ...res.items]
      page.value = next
      hasMore.value = res.items.length === CONTENT_LIST_PAGE_SIZE
    }
    finally {
      loadingMore.value = false
    }
  }

  async function refresh() {
    await refreshFirstPage()
  }

  // The page-1 answer lists everyone who wrote one of these; keep the last list while the
  // next loads, and keep a chosen person listed even if the answer leaves them out.
  const knownAuthors = ref<Array<{ id: string; name: string }>>([])
  watch(items, (val) => { if (val?.authors) knownAuthors.value = val.authors }, { immediate: true })
  const authorOptions = computed(() => [
    { label: 'Anyone', value: 'all' },
    { label: 'Mine', value: 'mine' },
    ...knownAuthors.value
      .filter(a => a.id !== sessionUser.value?.id)
      .map(a => ({ label: a.name || 'No name', value: a.id })),
  ])

  const ready = Promise.resolve(request).then(() => undefined)

  return {
    ready,
    typeSlug, isAllTypes, showType, selectedLocale, termFilter, termFilterName, clearTermFilter,
    search, searchTerm, statusFilter, inTrash, authorFilter, authorOptions, sort, filtered, clearFilters,
    items, listStatus, accumulated, hasMore, loadingMore, total, loadMore, refresh,
  }
}

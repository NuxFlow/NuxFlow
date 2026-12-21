import type { MediaFolder, MediaFoldersResponse, MediaItem } from '#shared/lib/media-types'

export const MEDIA_PAGE_SIZE = 60
const VIEW_MODE_KEY = 'nuxflow.media.viewMode'

export const MEDIA_KIND_OPTIONS = [
  { label: 'All files', value: 'all' },
  { label: 'Images', value: 'image' },
  { label: 'Videos', value: 'video' },
  { label: 'Audio', value: 'audio' },
  { label: 'Documents', value: 'document' },
]

export const MEDIA_SORT_OPTIONS = [
  { label: 'Newest first', value: 'newest' },
  { label: 'Oldest first', value: 'oldest' },
  { label: 'Name A–Z', value: 'name' },
  { label: 'Largest first', value: 'largest' },
]

/**
 * The media library's listing: folders, the files in view (one page at a time), finding,
 * the kind of file, order, and the grid/list view.
 *
 * Synchronous on purpose (a composable can't call useFetch after an await of its own):
 * the page awaits `ready` so the first page is in the server-rendered HTML.
 */
export function useMediaLibrary() {
  // undefined = every file, null = files outside any folder, otherwise a folder id.
  const selectedFolderId = ref<string | null | undefined>(undefined)

  const foldersRequest = useFetch<MediaFoldersResponse>('/api/v1/media/folders')
  const { data: folderData, refresh: refreshFolders } = foldersRequest
  const folders = computed<MediaFolder[]>(() => folderData.value?.folders ?? [])
  const unfolderedCount = computed(() => folderData.value?.unfolderedCount ?? 0)
  // Every file on the site: outside folders plus each folder's (not just the ones loaded so far).
  const allFilesCount = computed(() => unfolderedCount.value + folders.value.reduce((n, f) => n + (f.fileCount ?? 0), 0))
  const folderOptions = computed(() => [
    { label: 'No folder', value: null },
    ...folderTree(folders.value).map(r => ({ label: r.path, value: r.folder.id })),
  ])

  const mediaPage = ref(1)
  const viewMode = ref<'grid' | 'list'>('grid')
  onMounted(() => {
    const saved = window.localStorage.getItem(VIEW_MODE_KEY)
    if (saved === 'list' || saved === 'grid') viewMode.value = saved
  })
  watch(viewMode, (v) => {
    if (import.meta.client) window.localStorage.setItem(VIEW_MODE_KEY, v)
  })

  // Find (file name, alt text, caption), kind of file and order (GET /api/v1/media).
  const search = ref('')
  const searchTerm = ref('')
  let searchTimer: ReturnType<typeof setTimeout> | undefined
  watch(search, (v) => {
    clearTimeout(searchTimer)
    searchTimer = setTimeout(() => { searchTerm.value = v.trim() }, 300)
  })
  const kind = ref<'all' | 'image' | 'video' | 'audio' | 'document'>('all')
  const sort = ref<'newest' | 'oldest' | 'name' | 'largest'>('newest')

  watch([selectedFolderId, searchTerm, kind, sort], () => {
    mediaPage.value = 1
  })

  function listQuery(): Record<string, string> {
    const q: Record<string, string> = { limit: String(MEDIA_PAGE_SIZE), page: String(mediaPage.value), sort: sort.value }
    if (selectedFolderId.value !== undefined) q.folderId = selectedFolderId.value === null ? 'null' : selectedFolderId.value
    if (searchTerm.value) q.q = searchTerm.value
    if (kind.value !== 'all') q.kind = kind.value
    return q
  }

  const mediaRequest = useFetch<{ files: MediaItem[]; page: number; limit: number; total: number }>('/api/v1/media', {
    query: computed(() => listQuery()),
    watch: [selectedFolderId, searchTerm, kind, sort, mediaPage],
  })
  const { data, error: mediaError, refresh: refreshMedia } = mediaRequest

  const files = computed<MediaItem[]>(() => data.value?.files ?? [])
  const totalFiles = computed(() => data.value?.total ?? files.value.length)
  const pageRangeText = computed(() => {
    if (!totalFiles.value) return ''
    const start = (mediaPage.value - 1) * MEDIA_PAGE_SIZE + 1
    const end = Math.min(totalFiles.value, start + files.value.length - 1)
    return `${start}–${end} of ${totalFiles.value}`
  })
  /** Shown when the page has no files. */
  const emptyText = computed(() => searchTerm.value || kind.value !== 'all'
    ? 'Nothing matches'
    : selectedFolderId.value !== undefined ? 'No files in this folder' : 'No media uploaded yet')

  async function refresh() {
    await Promise.all([refreshFolders(), refreshMedia()])
  }

  const ready = Promise.all([foldersRequest, mediaRequest]).then(() => undefined)

  return {
    ready,
    selectedFolderId, folders, unfolderedCount, allFilesCount, folderOptions,
    mediaPage, viewMode, search, searchTerm, kind, sort,
    data, mediaError, files, totalFiles, pageRangeText, emptyText,
    refresh, refreshFolders, refreshMedia,
  }
}

export type MediaLibrary = ReturnType<typeof useMediaLibrary>

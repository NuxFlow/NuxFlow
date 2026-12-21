import type { ContentListItem } from '#shared/lib/content-list-types'
import { TRASH_DAYS } from '#shared/lib/content-trash'
import { trashRedirectProblem } from '~/utils/content-list'

export type TrashAddressChoice = '404' | 'redirect' | '410'

interface ContentRowActionsOptions {
  action: ReturnType<typeof useAdminAction>
  refresh: () => Promise<void>
}

/** The buttons on one row of the content list: duplicate, Trash, restore, delete for good. */
export function useContentRowActions(opts: ContentRowActionsOptions) {
  const { run } = opts.action
  const { confirm } = useConfirm()
  // A plain `string` URL for /api/v1/content/:id (CLAUDE.md, `$fetch` typing pitfalls).
  const contentUrl = (id: string): string => `/api/v1/content/${id}`

  async function duplicate(row: ContentListItem) {
    await run(async () => {
      const res = await $fetch<{ id: string }>('/api/v1/content', { method: 'POST', body: { duplicateOf: row.id } })
      await navigateTo(`/admin/content/${res.id}`)
    }, { key: `dup:${row.id}`, successTitle: 'Copy made — it\'s a draft', errorTitle: "Couldn't duplicate it" })
  }

  // Deleting moves an item to the Trash (content-trash.ts): nothing to type, it can be restored.
  // A live page first asks what its address should do (SEO audit C2): people and search
  // engines may have it bookmarked or linked.
  const trashTarget = ref<ContentListItem | null>(null)
  const trashModalOpen = ref(false)
  const trashChoice = ref<TrashAddressChoice>('404')
  const trashRedirect = ref('')
  const trashProblem = computed(() => (trashChoice.value === 'redirect' ? trashRedirectProblem(trashRedirect.value) : null))

  async function trashItem(row: ContentListItem, query: Record<string, string> = {}) {
    const url = contentUrl(row.id)
    await run(async () => {
      await $fetch<Record<string, unknown>>(url, { method: 'DELETE', query })
      await opts.refresh()
    }, {
      key: `trash:${row.id}`,
      successTitle: `Moved to the Trash. You can restore it from there for ${TRASH_DAYS} days.`,
      errorTitle: "Couldn't move it to the Trash",
    })
  }

  async function moveToTrash(row: ContentListItem) {
    if (row.status === 'published') {
      trashTarget.value = row
      trashChoice.value = '404'
      trashRedirect.value = ''
      trashModalOpen.value = true
      return
    }
    await trashItem(row)
  }

  async function confirmTrash() {
    const row = trashTarget.value
    if (!row || trashProblem.value) return
    const query: Record<string, string> = trashChoice.value === 'redirect'
      ? { redirect: trashRedirect.value.trim() }
      : trashChoice.value === '410' ? { gone: '1' } : {}
    await trashItem(row, query)
    trashModalOpen.value = false
  }

  async function restore(row: ContentListItem) {
    const url = contentUrl(row.id)
    await run(async () => {
      const res = await $fetch<{ slug: string, slugChanged: boolean }>(url, { method: 'PATCH', body: { restore: true } })
      await opts.refresh()
      return res
    }, {
      key: `restore:${row.id}`,
      successTitle: res => res.slugChanged
        ? `Restored as a draft at /${res.slug} (its old address is used by another page now)`
        : 'Restored as a draft',
      errorTitle: "Couldn't restore it",
    })
  }

  async function deleteForGood(row: ContentListItem) {
    const ok = await confirm({
      title: 'Delete this for good?',
      description: `"${row.title}" is deleted with its translations, comments and history. This can't be undone.`,
      confirmLabel: 'Delete for good',
    })
    if (!ok) return
    const url = contentUrl(row.id)
    await run(async () => {
      await $fetch<Record<string, unknown>>(url, { method: 'DELETE', query: { permanent: '1' } })
      await opts.refresh()
    }, { key: `purge:${row.id}`, successTitle: 'Deleted for good', errorTitle: "Couldn't delete it" })
  }

  return {
    duplicate, moveToTrash, confirmTrash, restore, deleteForGood,
    trashTarget, trashModalOpen, trashChoice, trashRedirect, trashProblem,
  }
}

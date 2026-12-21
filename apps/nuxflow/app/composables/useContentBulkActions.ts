import type { ContentListItem } from '#shared/lib/content-list-types'
import { TRASH_DAYS } from '#shared/lib/content-trash'
import { CONTENT_BULK_DONE, type ContentBulkAction } from '~/utils/content-list'

interface TaxonomyTerms {
  id: string
  name: string
  terms: Array<{ id: string; name: string }>
}

interface ContentBulkActionsOptions {
  action: ReturnType<typeof useAdminAction>
  /** The rows on screen. */
  rows: Ref<ContentListItem[]>
  /** The first page's answer: a new list (another filter) starts with nothing selected. */
  items: Ref<unknown>
  refresh: () => Promise<void>
}

/**
 * Selecting rows on the content list, then publishing, archiving, tagging or trashing them
 * together (editor+). Each item goes through its own PATCH/DELETE, so every rule (dates,
 * homepage, purges, hooks) applies exactly as it does one at a time.
 */
export function useContentBulkActions(opts: ContentBulkActionsOptions) {
  const { run } = opts.action
  const { confirm } = useConfirm()
  const { rows } = opts

  const selected = ref(new Set<string>())
  watch(opts.items, () => { selected.value = new Set() })
  const allSelected = computed(() => rows.value.length > 0 && rows.value.every(r => selected.value.has(r.id)))
  function toggle(id: string, on: boolean) {
    const next = new Set(selected.value)
    if (on) next.add(id)
    else next.delete(id)
    selected.value = next
  }
  function toggleAll(on: boolean) {
    selected.value = on ? new Set(rows.value.map(r => r.id)) : new Set()
  }

  /** One item's request for a bulk action. */
  function requestFor(action: ContentBulkAction, id: string) {
    const url: string = `/api/v1/content/${id}`
    if (action === 'trash') return $fetch<Record<string, unknown>>(url, { method: 'DELETE' })
    if (action === 'purge') return $fetch<Record<string, unknown>>(url, { method: 'DELETE', query: { permanent: '1' } })
    if (action === 'restore') return $fetch<Record<string, unknown>>(url, { method: 'PATCH', body: { restore: true } })
    return $fetch<Record<string, unknown>>(url, { method: 'PATCH', body: { status: action } })
  }

  async function bulk(action: ContentBulkAction) {
    const ids = [...selected.value]
    if (!ids.length) return
    if (action === 'purge') {
      const ok = await confirm({
        title: `Delete ${ids.length} item${ids.length === 1 ? '' : 's'} for good?`,
        description: 'Each is deleted with its translations, comments and history. This can\'t be undone.',
        confirmLabel: 'Delete for good',
      })
      if (!ok) return
    }
    const done = await run(async () => {
      const failed: string[] = []
      for (const id of ids) {
        try {
          await requestFor(action, id)
        }
        catch (err) {
          failed.push(`${rows.value.find(r => r.id === id)?.title ?? id}: ${getErrorMessage(err, 'failed')}`)
        }
      }
      await opts.refresh()
      if (failed.length) throw new Error(`${failed.length} of ${ids.length} didn't work — ${failed.slice(0, 3).join('; ')}`)
      return ids.length
    }, {
      key: 'bulk',
      // Moving to the Trash gets its own toast below, with Undo.
      successTitle: n => action === 'trash' ? undefined : `${n} item${n === 1 ? '' : 's'} ${CONTENT_BULK_DONE[action]}`,
      errorTitle: 'Some items weren\'t changed',
    })
    // Undo for a bulk move to the Trash (QA GAP-004). Restoring gives drafts back at their old
    // addresses, the same as Restore in the Trash, so the button says so.
    if (action === 'trash' && done) {
      opts.action.toast.add({
        title: `${done} item${done === 1 ? '' : 's'} moved to the Trash`,
        description: `You can restore ${done === 1 ? 'it' : 'them'} from the Trash for ${TRASH_DAYS} days.`,
        color: 'success',
        actions: [{
          label: 'Undo (restore as drafts)',
          onClick: () => { selected.value = new Set(ids); void bulk('restore') },
        }],
      })
    }
  }

  // ── Tagging the selection ───────────────────────────────────────────────────
  const bulkTagOpen = ref(false)
  const bulkTagMode = ref<'add' | 'remove'>('add')
  const bulkTagTaxonomies = ref<TaxonomyTerms[]>([])
  const bulkTagTermIds = ref(new Set<string>())
  const bulkTagLoading = ref(false)

  // The site's categories and tags are loaded the first time the box opens.
  async function openBulkTag() {
    bulkTagTermIds.value = new Set()
    bulkTagMode.value = 'add'
    bulkTagOpen.value = true
    if (bulkTagTaxonomies.value.length) return
    bulkTagLoading.value = true
    try {
      const taxRes = await $fetch<{ taxonomies: Array<{ id: string; name: string }> }>('/api/v1/taxonomies')
      const groups = await Promise.all(taxRes.taxonomies.map(async (tax) => {
        const url: string = `/api/v1/taxonomies/${tax.id}/terms`
        const termRes = await $fetch<{ terms: Array<{ id: string; name: string }> }>(url)
        return { id: tax.id, name: tax.name, terms: termRes.terms }
      }))
      bulkTagTaxonomies.value = groups.filter(g => g.terms.length > 0)
    }
    finally {
      bulkTagLoading.value = false
    }
  }

  function toggleBulkTagTerm(termId: string, on: boolean) {
    const next = new Set(bulkTagTermIds.value)
    if (on) next.add(termId)
    else next.delete(termId)
    bulkTagTermIds.value = next
  }

  async function applyBulkTags() {
    const itemIds = [...selected.value]
    const termIds = [...bulkTagTermIds.value]
    if (!itemIds.length || !termIds.length) return
    const url: string = '/api/v1/content/bulk-terms'
    await run(async () => {
      await $fetch<Record<string, unknown>>(url, {
        method: 'POST',
        body: {
          itemIds,
          addTermIds: bulkTagMode.value === 'add' ? termIds : [],
          removeTermIds: bulkTagMode.value === 'remove' ? termIds : [],
        },
      })
      bulkTagOpen.value = false
      selected.value = new Set()
      await opts.refresh()
    }, {
      key: 'bulk-tags',
      successTitle: `${bulkTagMode.value === 'add' ? 'Tagged' : 'Removed tags from'} ${itemIds.length} item${itemIds.length === 1 ? '' : 's'}`,
      errorTitle: "Couldn't update tags",
    })
  }

  return {
    selected, allSelected, toggle, toggleAll, bulk,
    bulkTagOpen, bulkTagMode, bulkTagTaxonomies, bulkTagTermIds, bulkTagLoading,
    openBulkTag, toggleBulkTagTerm, applyBulkTags,
  }
}

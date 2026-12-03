import type { ConfirmOptions } from './useConfirm'

/**
 * Warns before losing work: the browser's own prompt on closing or reloading the tab
 * (`beforeunload` can't show a custom dialog), and the app's confirm dialog when leaving
 * the page inside the admin. `when` is read at the moment of leaving.
 */
export function useUnsavedChangesGuard(when: () => boolean, dialog: Partial<ConfirmOptions> = {}) {
  const { confirm } = useConfirm()

  function onBeforeUnload(e: BeforeUnloadEvent) {
    if (!when()) return
    e.preventDefault()
    e.returnValue = ''
  }
  onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
  onBeforeUnmount(() => window.removeEventListener('beforeunload', onBeforeUnload))

  onBeforeRouteLeave(async () => {
    if (!when()) return true
    return await confirm({
      title: 'Leave with unsaved changes?',
      description: 'What you changed here isn\'t saved yet.',
      confirmLabel: 'Leave',
      cancelLabel: 'Stay',
      color: 'warning',
      ...dialog,
    })
  })
}

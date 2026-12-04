import { PRESENCE_BEAT_MS } from '#shared/lib/content-presence'

/**
 * "Someone else is editing this" (content-editor audit F4): while the editor is open on an
 * item, tell the server every PRESENCE_BEAT_MS and keep the list of anyone else who has it
 * open. A notice only; saving is still decided by the version check. Quietly does nothing
 * when a beat fails (a lost beat only delays the notice).
 */
export function useEditingPresence(itemId: Ref<string | null>) {
  const others = ref<Array<{ userId: string; name: string }>>([])
  let timer: ReturnType<typeof setInterval> | undefined
  let current: string | null = null

  async function beat() {
    if (!current || document.visibilityState === 'hidden') return
    try {
      const res = await $fetch<{ others: Array<{ userId: string; name: string }> }>('/_nuxflow/editing', { method: 'POST', body: { action: 'here', item: current } })
      others.value = res.others
    }
    catch {
      // Keep the last answer.
    }
  }

  function leave() {
    if (!current) return
    const body = JSON.stringify({ action: 'leave', item: current })
    // sendBeacon survives the tab closing; a normal request covers in-app navigation.
    if (!navigator.sendBeacon?.('/_nuxflow/editing', new Blob([body], { type: 'application/json' }))) {
      $fetch('/_nuxflow/editing', { method: 'POST', body: { action: 'leave', item: current } }).catch(() => null)
    }
  }

  function start(id: string | null) {
    if (current && current !== id) leave()
    clearInterval(timer)
    current = id
    others.value = []
    if (!id) return
    void beat()
    timer = setInterval(beat, PRESENCE_BEAT_MS)
  }

  function onVisible() {
    if (document.visibilityState === 'visible') void beat()
  }

  onMounted(() => {
    watch(itemId, start, { immediate: true })
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('pagehide', leave)
  })
  onBeforeUnmount(() => {
    clearInterval(timer)
    leave()
    current = null
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener('pagehide', leave)
  })

  return { others }
}

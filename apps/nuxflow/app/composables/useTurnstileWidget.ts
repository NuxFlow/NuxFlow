// A visitor form's Turnstile widget. A token works once: Cloudflare refuses it the second
// time, so a form that failed (sold out, a time taken, a typo) and is sent again would fail
// its spam check. reset() after every attempt gets the next one a fresh token.
// Bind `widget` with ref="..." on <NuxtTurnstile> and `token` with v-model.
export function useTurnstileWidget() {
  const token = ref('')
  const widget = ref<{ reset: () => void } | null>(null)

  function reset() {
    token.value = ''
    widget.value?.reset()
  }

  return { token, widget, reset }
}

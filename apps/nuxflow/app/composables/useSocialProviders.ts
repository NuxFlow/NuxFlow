/** Which social sign-in buttons work here (GET /api/v1/auth/captcha): only configured ones show. */
export async function useSocialProviders() {
  const { data } = await useFetch<{ socialProviders?: Array<'google' | 'github'> }>('/api/v1/auth/captcha', {
    key: 'social-providers',
    headers: useRequestHeaders(['host']),
  })
  const providers = computed(() => data.value?.socialProviders ?? [])
  return {
    providers,
    has: (p: 'google' | 'github') => providers.value.includes(p),
  }
}

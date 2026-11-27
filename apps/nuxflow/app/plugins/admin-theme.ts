// Applies the user's saved Admin accent and neutral surface palette during both SSR
// and client navigation on /admin/* routes. Public pages keep their own theme CSS.
export default defineNuxtPlugin(() => {
  const route = useRoute()
  const { apply } = useAdminTheme()

  if (route.path === '/admin' || route.path.startsWith('/admin/')) {
    apply()
  }

  watch(() => route.path, (path) => {
    if (path === '/admin' || path.startsWith('/admin/')) {
      apply()
    }
  })
})

<script setup lang="ts">
import { menuLinkHref, menuLinkRel, type MenuLink, type MenuItem } from '#shared/lib/menu-types'
import { COOKIE_SETTINGS_HASH, cookieBannerApplies } from '#shared/lib/cookie-banner'
import type { PublicSite } from '#shared/lib/public-site-types'
import { localizeSiteName } from '#shared/lib/site-translations'

// The page's language's own menu when it has one (or the site's, with links to that
// language's translations) — see /api/public/menus/[location].
const menuLocaleQuery = useMenuLocaleQuery()
const { data: menu } = await useFetch<{ items: unknown[] } | null>('/api/public/menus/footer', {
  headers: useRequestHeaders(['host']),
  query: menuLocaleQuery,
})

const menuItems = computed<MenuItem[]>(() => (menu.value?.items ?? []) as MenuItem[])
// Items limited to signed-in, signed-out or member visitors appear once the page has loaded.
const navItems = useMenuForVisitor(menuItems)

function href(item: MenuItem | MenuLink) {
  return menuLinkHref(item)
}

const { t } = usePublicText()

// An item with links under it becomes a column, headed by its label (the usual "Company /
// Help / Legal" footer); single links stay in the bottom row beside the copyright line.
const columns = computed(() => navItems.value.filter(i => (i.children ?? []).length > 0))
const looseLinks = computed(() => navItems.value.filter(i => !(i.children ?? []).length && i.type !== 'heading'))
const LINK_CLASS = 'text-sm text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors aria-[current=page]:text-gray-900 dark:aria-[current=page]:text-white'

// "Cookie settings" opens the choices panel (PublicCookieConsent listens for the link). Always
// there while the site counts views (visitors must be able to object), otherwise only when the
// banner applies, which is known only in the browser (the page's consent marker).
const { data: site } = usePublicSite()
const bannerApplies = ref(false)
const showCookieLink = computed(() => Boolean(site.value?.pageViews) || bannerApplies.value)
onMounted(() => {
  bannerApplies.value = cookieBannerApplies(site.value?.cookieBanner, document.documentElement)
})
const year = new Date().getFullYear()
const socialLinks = computed(() => {
  if (site.value?.showFooterSocial === false) return []
  return (site.value?.seo?.socialProfiles ?? [])
    .filter(u => /^https?:\/\//i.test(u))
    .map((url) => {
      try {
        const host = new URL(url).hostname.replace(/^www\./, '')
        return { url, label: host }
      } catch {
        return { url, label: url }
      }
    })
})
</script>

<template>
  <footer
    v-if="site?.footerMode !== 'never'"
    :class="{ 'nuxflow-footer-auto': site?.footerMode === 'auto' }"
    class="border-t border-gray-200 dark:border-gray-800 bg-white/80 dark:bg-gray-900/80 backdrop-blur-sm"
  >
    <!-- Columns: one per item with links under it. -->
    <nav
      v-if="columns.length"
      class="nuxflow-footer-columns max-w-6xl mx-auto px-4 sm:px-6 pt-8 pb-2 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-x-6 gap-y-8"
      :aria-label="t('footerMenu')"
    >
      <div v-for="col in columns" :key="col.id" class="nuxflow-footer-column">
        <p v-if="col.type === 'heading'" class="text-sm font-semibold text-gray-900 dark:text-white mb-3"><PublicMenuLabel :link="col" /></p>
        <NuxtLink
          v-else
          :to="href(col)"
          :target="col.target"
          :rel="menuLinkRel(col)"
          class="block text-sm font-semibold text-gray-900 dark:text-white hover:text-primary-600 transition-colors mb-3"
        >
          <PublicMenuLabel :link="col" />
        </NuxtLink>
        <ul class="space-y-2">
          <li v-for="child in col.children" :key="child.id">
            <NuxtLink :to="href(child)" :target="child.target" :rel="menuLinkRel(child)" :class="LINK_CLASS">
              <PublicMenuLabel :link="child" />
              <UIcon v-if="child.target === '_blank'" name="i-lucide-external-link" class="w-3 h-3 inline ml-0.5 align-middle" />
            </NuxtLink>
          </li>
        </ul>
      </div>
    </nav>

    <div class="max-w-6xl mx-auto px-4 sm:px-6 py-6 flex flex-wrap items-center justify-between gap-4">
      <p class="text-sm text-gray-500 dark:text-gray-400">
        {{ site?.footerText || `© ${year} ${localizeSiteName(site, menuLocaleQuery.locale)}`.trim() }}
      </p>
      <div v-if="looseLinks.length || socialLinks.length || showCookieLink" class="flex flex-wrap items-center gap-x-6 gap-y-2">
        <!-- Its own landmark only when there are no columns (one "Footer menu" per page). -->
        <component
          :is="columns.length ? 'div' : 'nav'"
          v-if="looseLinks.length || showCookieLink"
          class="flex flex-wrap gap-x-6 gap-y-2"
          :aria-label="columns.length ? undefined : t('footerMenu')"
        >
          <NuxtLink
            v-for="item in looseLinks"
            :key="item.id"
            :to="href(item)"
            :target="item.target"
            :rel="menuLinkRel(item)"
            :class="LINK_CLASS"
          >
            <PublicMenuLabel :link="item" />
            <UIcon v-if="item.target === '_blank'" name="i-lucide-external-link" class="w-3 h-3 inline ml-0.5 align-middle" />
          </NuxtLink>
          <a
            v-if="showCookieLink"
            :href="COOKIE_SETTINGS_HASH"
            class="text-sm text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors"
          >{{ t('cookieSettings') }}</a>
        </component>
        <div v-if="socialLinks.length" class="flex flex-wrap items-center gap-x-4 gap-y-1">
          <a
            v-for="link in socialLinks"
            :key="link.url"
            :href="link.url"
            target="_blank"
            rel="noopener noreferrer"
            class="text-sm text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors"
          >
            {{ link.label }}
          </a>
        </div>
      </div>
    </div>
  </footer>
</template>

<style>
/* "Only on pages without a Footer block". In CSS because the layout can't know during the
   server render which blocks the page will have; this way it never flashes. */
body:has(#main-content .canvas-footer) .nuxflow-footer-auto {
  display: none;
}
</style>

<script setup lang="ts">
import { menuLinkHref, type MenuLink, type MenuItem } from '#shared/lib/menu-types'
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

const navItems = computed<MenuItem[]>(() => (menu.value?.items ?? []) as MenuItem[])

function href(item: MenuItem | MenuLink) {
  return menuLinkHref(item)
}

const { t } = usePublicText()

// "Cookie settings" reopens the cookie banner (PublicCookieConsent listens for the link). Only
// in the browser, where the page's consent marker can be read, and only when the banner applies.
const { data: site } = usePublicSite()
const showCookieLink = ref(false)
onMounted(() => {
  showCookieLink.value = cookieBannerApplies(site.value?.cookieBanner, document.documentElement)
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
  <footer class="border-t border-gray-200 dark:border-gray-800 bg-white/80 dark:bg-gray-900/80 backdrop-blur-sm">
    <div class="max-w-6xl mx-auto px-4 sm:px-6 py-6 flex flex-wrap items-center justify-between gap-4">
      <p class="text-sm text-gray-500 dark:text-gray-400">
        {{ site?.footerText || `© ${year} ${localizeSiteName(site, menuLocaleQuery.locale)}`.trim() }}
      </p>
      <div v-if="navItems.length || socialLinks.length || showCookieLink" class="flex flex-wrap items-center gap-x-6 gap-y-2">
        <nav v-if="navItems.length || showCookieLink" class="flex flex-wrap gap-x-6 gap-y-2" :aria-label="t('footerMenu')">
          <template v-for="item in navItems" :key="item.id">
            <span v-if="item.type === 'heading'" class="text-sm font-medium text-gray-700 dark:text-gray-300">{{ item.label }}</span>
            <NuxtLink
              v-else
              :to="href(item)"
              :target="item.target"
              class="text-sm text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors aria-[current=page]:text-gray-900 dark:aria-[current=page]:text-white"
            >
              {{ item.label }}
              <UIcon v-if="item.target === '_blank'" name="i-lucide-external-link" class="w-3 h-3 inline ml-0.5 align-middle" />
            </NuxtLink>
            <NuxtLink
              v-for="child in item.children"
              :key="child.id"
              :to="href(child)"
              :target="child.target"
              class="text-sm text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors aria-[current=page]:text-gray-900 dark:aria-[current=page]:text-white"
            >
              {{ child.label }}
              <UIcon v-if="child.target === '_blank'" name="i-lucide-external-link" class="w-3 h-3 inline ml-0.5 align-middle" />
            </NuxtLink>
          </template>
          <a
            v-if="showCookieLink"
            :href="COOKIE_SETTINGS_HASH"
            class="text-sm text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors"
          >Cookie settings</a>
        </nav>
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

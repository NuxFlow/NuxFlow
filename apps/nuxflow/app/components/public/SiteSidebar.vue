<script setup lang="ts">
import { menuLinkHref, menuLinkRel, type MenuLink, type MenuItem } from '#shared/lib/menu-types'

// The page's language's own menu when it has one (or the site's, with links to that
// language's translations) — see /api/public/menus/[location].
const menuLocaleQuery = useMenuLocaleQuery()
const { data: menu } = await useFetch<{ items: unknown[] } | null>('/api/public/menus/sidebar', {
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
</script>

<template>
  <!-- Beside the page on wide screens; below it on phones and tablets, so its links are
  never out of reach. -->
  <aside v-if="navItems.length" class="w-full lg:w-52 shrink-0 border-t lg:border-t-0 lg:border-l border-gray-200 dark:border-gray-800">
    <nav class="lg:sticky lg:top-14 py-6 px-4 lg:px-3 space-y-0.5 max-w-6xl mx-auto" :aria-label="t('sideMenu')">
      <template v-for="item in navItems" :key="item.id">
        <p v-if="item.type === 'heading'" class="px-3 pt-3 pb-1 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
          <PublicMenuLabel :link="item" />
        </p>
        <NuxtLink
          v-else
          :to="href(item)"
          :target="item.target"
          :rel="menuLinkRel(item)"
          class="flex items-center gap-2 px-3 py-2 rounded-lg text-sm font-medium text-gray-600 dark:text-gray-400 hover:bg-black/5 dark:hover:bg-white/5 hover:text-gray-900 dark:hover:text-white transition-colors aria-[current=page]:text-gray-900 dark:aria-[current=page]:text-white aria-[current=page]:bg-black/5 dark:aria-[current=page]:bg-white/5"
        >
          <PublicMenuLabel :link="item" />
          <UIcon v-if="item.target === '_blank'" name="i-lucide-external-link" class="w-3 h-3 text-gray-400 ml-auto shrink-0" />
        </NuxtLink>
        <NuxtLink
          v-for="child in item.children"
          :key="child.id"
          :to="href(child)"
          :target="child.target"
          :rel="menuLinkRel(child)"
          class="flex items-center gap-2 pl-7 pr-3 py-1.5 rounded-lg text-sm text-gray-500 dark:text-gray-400 hover:bg-black/5 dark:hover:bg-white/5 hover:text-gray-900 dark:hover:text-white transition-colors aria-[current=page]:text-gray-900 dark:aria-[current=page]:text-white aria-[current=page]:bg-black/5 dark:aria-[current=page]:bg-white/5"
        >
          <PublicMenuLabel :link="child" />
          <UIcon v-if="child.target === '_blank'" name="i-lucide-external-link" class="w-3 h-3 text-gray-400 ml-auto shrink-0" />
        </NuxtLink>
      </template>
    </nav>
  </aside>
</template>

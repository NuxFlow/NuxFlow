<script setup lang="ts">
import type { PublicSite } from '#shared/lib/public-site-types'
import { localizeSiteName } from '#shared/lib/site-translations'
import { menuLinkHref, menuLinkRel, type MenuLink, type MenuItem } from '#shared/lib/menu-types'

const logoHeightClass = computed(() => {
  const size = site.value?.logoSize ?? 'md'
  if (size === 'sm') return 'h-6'
  if (size === 'lg') return 'h-10'
  return 'h-8'
})

const { data: site } = await usePublicSite()
// The page's language's own menu when it has one (or the site's, with links to that
// language's translations) — see /api/public/menus/[location].
const menuLocaleQuery = useMenuLocaleQuery()
const { data: menu } = await useFetch<{ items: unknown[] } | null>('/api/public/menus/header', {
  headers: useRequestHeaders(['host']),
  query: menuLocaleQuery,
})

const cart = useCart()
const { loggedIn } = useUserSession()

const menuItems = computed<MenuItem[]>(() => (menu.value?.items ?? []) as MenuItem[])
// Items limited to signed-in, signed-out or member visitors appear once the page has loaded.
const navItems = useMenuForVisitor(menuItems)

function href(item: MenuItem | MenuLink) {
  return menuLinkHref(item)
}

const { t } = usePublicText()

// A top-level item set to "Show as a button" (e.g. "Book now"): filled in the theme's colour.
const BUTTON_CLASS = 'inline-flex items-center justify-center gap-1 px-3.5 py-1.5 rounded-lg text-sm font-semibold bg-primary-500 hover:bg-primary-600 text-[color:var(--nuxflow-on-primary,#0f172a)] transition-colors nuxflow-menu-button'
const isButton = (item: MenuItem) => item.style === 'button' && item.type !== 'heading' && !(item.children ?? []).length

// A drop-down's parent is lit while the visitor is on one of its pages (the "active trail");
// NuxtLink's own aria-current only marks the exact link.
const currentPath = computed(() => route.path.replace(/\/+$/, '') || '/')
function childActive(item: MenuItem): boolean {
  return (item.children ?? []).some(c => (href(c).split(/[?#]/)[0]!.replace(/\/+$/, '') || '/') === currentPath.value)
}

const mobileOpen = ref(false)
const route = useRoute()
watch(() => route.path, () => { mobileOpen.value = false; openDropdownId.value = null })

// ── Desktop dropdown state (hover, keyboard focus, and click/tap all drive the same
// state instead of a CSS-only group-hover, which never fires on tap and made the
// dropdown's own links unreachable by touch — the parent link's tap just navigated away
// instead of ever revealing them). ──────────────────────────────────────────────────
const openDropdownId = ref<string | null>(null)
const dropdownRefs = new Map<string, HTMLElement>()

function setDropdownRef(id: string, el: unknown) {
  if (el instanceof HTMLElement) dropdownRefs.set(id, el)
  else dropdownRefs.delete(id)
}

// Set while a drop-down is open only because the mouse is over it. A mouse reaching the
// chevron opens it on the way, so that click must keep it open rather than close it.
const hoverOpenedId = ref<string | null>(null)

function openDropdown(id: string) {
  openDropdownId.value = id
}

function closeDropdown(id?: string) {
  if (!id || openDropdownId.value === id) {
    openDropdownId.value = null
    hoverOpenedId.value = null
  }
}

function toggleDropdown(id: string) {
  if (hoverOpenedId.value === id && openDropdownId.value === id) {
    hoverOpenedId.value = null
    return
  }
  hoverOpenedId.value = null
  openDropdownId.value = openDropdownId.value === id ? null : id
}

// Gated to real mouse pointers only (not touch/pen) — reaching the chevron button with a
// mouse necessarily moves the pointer through this wrapper first, which would otherwise
// fire "open" immediately before the click's own toggle fires and closes it right back.
// On a real touchscreen this is worse: several mobile browsers synthesize a hover/pointer
// event on a first tap for hover-compatibility, which would silently eat that first tap the
// same way. Excluding non-mouse pointers here means touch is driven purely by the click
// handler below (a plain, unambiguous open/closed toggle with no hover state to fight).
function onPointerEnter(e: PointerEvent, id: string) {
  if (e.pointerType === 'mouse' && openDropdownId.value !== id) {
    openDropdown(id)
    hoverOpenedId.value = id
  }
}

function onPointerLeave(e: PointerEvent, id: string) {
  if (e.pointerType === 'mouse') closeDropdown(id)
}

// Tabbing between the label link, the toggle button, and the dropdown's own child links
// (all inside the same wrapper) must not close it — only leaving the wrapper entirely
// should. relatedTarget is the element gaining focus; null when focus leaves the document
// (e.g. to the browser chrome), which is also treated as "left the group".
function onDropdownFocusOut(e: FocusEvent, id: string) {
  const container = e.currentTarget as HTMLElement
  const next = e.relatedTarget as Node | null
  if (!next || !container.contains(next)) closeDropdown(id)
}

// ── Language Switcher State ──────────────────────────────────────────────────
const colorMode = useColorMode()
const availableLocales = useActiveLocales()
const showLangMenu = ref(false)
const langDropdown = ref<HTMLElement | null>(null)

const currentLocale = computed(() => {
  const pathParts = route.path.split('/').filter(Boolean)
  const firstPart = pathParts[0]
  if (firstPart && availableLocales.value.some(l => l.locale === firstPart)) {
    return firstPart
  }
  return site.value?.locale || 'en'
})

const LOCALE_NAMES: Record<string, string> = {
  en: 'English',
  es: 'Español',
  fr: 'Français',
  de: 'Deutsch',
  it: 'Italiano',
  pt: 'Português',
  nl: 'Nederlands',
  pl: 'Polski',
  ja: '日本語',
  'zh-CN': '简体中文',
  'zh-TW': '繁體中文',
  ko: '한국어',
  ar: 'العربية',
  ru: 'Русский',
  hi: 'हिन्दी'
}

function getLocaleName(code: string) {
  return LOCALE_NAMES[code] || code.toUpperCase()
}

function getLocalePath(item: { locale: string; slug: string }) {
  return localePath(item.locale, item.slug, site.value?.locale || 'en')
}

// Escape closes whatever is open and puts focus back on the button that opened it.
const mobileButton = ref<HTMLElement | null>(null)
const langButton = ref<HTMLElement | null>(null)
function onKeydown(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  if (openDropdownId.value) {
    dropdownRefs.get(openDropdownId.value)?.querySelector<HTMLElement>('button[aria-haspopup]')?.focus()
    openDropdownId.value = null
  } else if (showLangMenu.value) {
    showLangMenu.value = false
    langButton.value?.focus()
  } else if (mobileOpen.value) {
    mobileOpen.value = false
    mobileButton.value?.focus()
  }
}

function handleClickOutside(e: MouseEvent) {
  if (langDropdown.value && !langDropdown.value.contains(e.target as Node)) {
    showLangMenu.value = false
  }
  if (openDropdownId.value) {
    const openEl = dropdownRefs.get(openDropdownId.value)
    if (openEl && !openEl.contains(e.target as Node)) {
      openDropdownId.value = null
    }
  }
}

// ── A menu too long for the screen ──────────────────────────────────────────
// From 1024px up the menu sits in the header row; when its items don't fit there (a long
// menu on a small laptop), the header switches to the menu button, as on a phone, and
// remembers how wide the menu needs to be so it switches back once there's room again.
const alwaysHamburger = computed(() => Boolean(site.value?.alwaysHamburgerMenu))
const compact = ref(false)
const isCompact = computed(() => alwaysHamburger.value || compact.value)
const neededWidth = ref(0)
const headerRow = ref<HTMLElement | null>(null)
const desktopNav = ref<HTMLElement | null>(null)
// Stands where the menu was while compact, so the room it would have is still measurable.
const navSpace = ref<HTMLElement | null>(null)
let rowObserver: ResizeObserver | null = null
let wideQuery: MediaQueryList | null = null

function checkMenuFits() {
  if (alwaysHamburger.value || !wideQuery?.matches) return
  if (!compact.value) {
    const nav = desktopNav.value
    // An open drop-down sticks out of the menu and would read as overflow.
    if (!nav || openDropdownId.value) return
    if (nav.scrollWidth > nav.clientWidth + 1) {
      neededWidth.value = nav.scrollWidth
      openDropdownId.value = null
      compact.value = true
    }
  } else if (navSpace.value && navSpace.value.clientWidth >= neededWidth.value) {
    compact.value = false
    mobileOpen.value = false
  }
}

// Different items need a different width: measure again.
watch(navItems, () => {
  compact.value = false
  void nextTick(checkMenuFits)
})

onMounted(() => {
  window.addEventListener('click', handleClickOutside)
  window.addEventListener('keydown', onKeydown)
  wideQuery = window.matchMedia('(min-width: 1024px)')
  rowObserver = new ResizeObserver(() => checkMenuFits())
  if (headerRow.value) rowObserver.observe(headerRow.value)
  checkMenuFits()
  // A web font arriving changes the menu's width without the header changing size.
  void document.fonts?.ready.then(checkMenuFits)
})

onUnmounted(() => {
  window.removeEventListener('click', handleClickOutside)
  window.removeEventListener('keydown', onKeydown)
  rowObserver?.disconnect()
})
</script>

<template>
  <header
    v-if="site?.showHeader !== false"
    :class="['glass z-50', site?.showStickyHeader !== false ? 'sticky top-0' : '']"
    :data-menu-compact="isCompact || undefined"
    style="border-bottom: 1px solid var(--glass-border);"
  >
    <div ref="headerRow" class="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center gap-6">
      <!-- Logo -->
      <NuxtLink to="/" class="shrink-0 flex items-center hover:opacity-80 transition-opacity">
        <template v-if="site?.logoUrl">
          <img
            :src="site.logoUrl"
            :alt="site.logoAlt || site.name || 'Logo'"
            :class="[logoHeightClass, 'w-auto max-w-[160px] object-contain', site.logoDarkUrl ? 'dark:hidden' : '']"
          >
          <img
            v-if="site.logoDarkUrl"
            :src="site.logoDarkUrl"
            :alt="site.logoAlt || site.name || 'Logo'"
            :class="[logoHeightClass, 'w-auto max-w-[160px] object-contain hidden dark:block']"
          >
        </template>
        <span v-else class="font-bold text-lg text-gray-900 dark:text-white">
          {{ localizeSiteName(site, menuLocaleQuery.locale) || 'NuxFlow' }}
        </span>
      </NuxtLink>

      <!-- Desktop nav -->
      <div v-if="navItems.length && isCompact" ref="navSpace" class="hidden lg:block flex-1 min-w-0" aria-hidden="true" />
      <nav
        v-else-if="navItems.length"
        ref="desktopNav"
        class="hidden lg:flex items-center gap-1 flex-1 min-w-0 whitespace-nowrap"
        :aria-label="t('mainMenu')"
      >
        <template v-for="item in navItems" :key="item.id">
          <!-- Item with dropdown — hover (mouse), focus (keyboard, via focusin/focusout
          below), and click/tap (touch) all drive the same `openDropdownId` state, rather
          than a CSS-only group-hover that never fires on tap: the label link's own tap
          used to just navigate away, since there was no separate control tap could target
          to open the submenu without leaving the page. -->
          <div
            v-if="item.children && item.children.length > 0"
            :ref="(el) => setDropdownRef(item.id, el)"
            class="relative"
            @pointerenter="onPointerEnter($event, item.id)"
            @pointerleave="onPointerLeave($event, item.id)"
            @focusout="onDropdownFocusOut($event, item.id)"
          >
            <div class="flex items-center rounded-lg hover:bg-black/5 dark:hover:bg-white/5">
              <!-- A heading has no page of its own: the whole label opens the drop-down. -->
              <button
                v-if="item.type === 'heading'"
                type="button"
                class="flex items-center gap-1 pl-3 pr-2 py-1.5 text-sm font-medium text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors data-[active-trail]:text-gray-900 dark:data-[active-trail]:text-white"
                :data-active-trail="childActive(item) || undefined"
                :aria-expanded="openDropdownId === item.id"
                :aria-controls="`site-submenu-${item.id}`"
                aria-haspopup="true"
                @click.stop="toggleDropdown(item.id)"
              >
                <PublicMenuLabel :link="item" />
                <UIcon name="i-lucide-chevron-down" class="w-3 h-3 transition-transform" :class="openDropdownId === item.id ? 'rotate-180' : ''" />
              </button>
              <template v-else>
              <NuxtLink
                :to="href(item)"
                :target="item.target"
                :rel="menuLinkRel(item)"
                :data-active-trail="childActive(item) || undefined"
                class="pl-3 pr-1 py-1.5 text-sm font-medium text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors aria-[current=page]:text-gray-900 dark:aria-[current=page]:text-white data-[active-trail]:text-gray-900 dark:data-[active-trail]:text-white"
              >
                <PublicMenuLabel :link="item" />
              </NuxtLink>
              <button
                type="button"
                class="pr-2 pl-0.5 py-1.5 text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white transition-colors"
                :aria-expanded="openDropdownId === item.id"
                :aria-controls="`site-submenu-${item.id}`"
                :aria-label="t('submenu', { label: item.label })"
                aria-haspopup="true"
                @click.stop="toggleDropdown(item.id)"
              >
                <UIcon name="i-lucide-chevron-down" class="w-3 h-3 transition-transform" :class="openDropdownId === item.id ? 'rotate-180' : ''" />
              </button>
              </template>
            </div>
            <!-- Deliberately v-show + opacity/pointer-events, not v-if or visibility:hidden:
            v-if would unmount the links, and visibility:hidden removes descendants from the
            tab order entirely — either way made them permanently unreachable once closed,
            regardless of how they were reopened. -->
            <div
              v-show="openDropdownId === item.id"
              :id="`site-submenu-${item.id}`"
              class="absolute left-0 top-full mt-1 w-48 whitespace-normal glass rounded-xl shadow-lg border border-gray-200 dark:border-gray-700 overflow-hidden z-50"
            >
              <NuxtLink
                v-for="child in item.children"
                :key="child.id"
                :to="href(child)"
                :target="child.target"
                :rel="menuLinkRel(child)"
                class="flex items-center gap-2 px-4 py-2.5 text-sm text-gray-700 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/5 hover:text-primary-600 transition-colors aria-[current=page]:text-primary-600 aria-[current=page]:font-medium"
                @click="closeDropdown(item.id)"
              >
                <PublicMenuLabel :link="child" />
                <UIcon v-if="child.target === '_blank'" name="i-lucide-external-link" class="w-3 h-3 ml-auto text-gray-400" />
              </NuxtLink>
            </div>
          </div>

          <!-- Simple link -->
          <NuxtLink
            v-else-if="item.type !== 'heading'"
            :to="href(item)"
            :target="item.target"
            :rel="menuLinkRel(item)"
            :class="isButton(item) ? ['ml-1', BUTTON_CLASS] : 'flex items-center gap-1 px-3 py-1.5 rounded-lg text-sm font-medium text-gray-600 dark:text-gray-400 hover:bg-black/5 dark:hover:bg-white/5 hover:text-gray-900 dark:hover:text-white transition-colors aria-[current=page]:text-gray-900 dark:aria-[current=page]:text-white'"
          >
            <PublicMenuLabel :link="item" />
            <UIcon v-if="item.target === '_blank'" name="i-lucide-external-link" class="w-3 h-3 text-gray-400" />
          </NuxtLink>
        </template>
      </nav>

      <div class="flex items-center gap-2 ml-auto">
        <!-- Language Switcher. Client-only: the page fills in its languages after this header
             has already been server-rendered, so SSR always saw none (QA BUG-007). -->
        <ClientOnly>
        <div v-if="availableLocales && availableLocales.length > 1" ref="langDropdown" class="relative">
          <button
            ref="langButton"
            type="button"
            :aria-expanded="showLangMenu"
            aria-controls="site-language-menu"
            :aria-label="t('chooseLanguage')"
            class="flex items-center gap-1.5 px-2 sm:px-3 py-1.5 rounded-lg text-xs font-semibold text-gray-600 dark:text-gray-400 hover:bg-black/5 dark:hover:bg-white/5 hover:text-gray-900 dark:hover:text-white transition-colors cursor-pointer select-none"
            @click.stop="showLangMenu = !showLangMenu"
          >
            <UIcon name="i-lucide-globe" class="w-4 h-4" />
            <!-- Globe only on phones, or the menu button is pushed off screen (QA BUG-046). -->
            <span class="hidden sm:inline uppercase tracking-wider font-mono">{{ currentLocale }}</span>
            <UIcon name="i-lucide-chevron-down" class="hidden sm:inline w-3.5 h-3.5 transition-transform duration-200" :class="showLangMenu ? 'rotate-180' : ''" />
          </button>
          
          <div
            v-if="showLangMenu"
            id="site-language-menu"
            class="absolute right-0 top-full mt-2 w-44 glass rounded-xl shadow-xl border border-gray-200 dark:border-gray-700 overflow-hidden z-50 py-1"
          >
            <NuxtLink
              v-for="loc in availableLocales"
              :key="loc.locale"
              :to="getLocalePath(loc)"
              class="flex items-center gap-2.5 px-4 py-2.5 text-xs text-gray-700 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/5 hover:text-primary-500 transition-colors font-medium cursor-pointer"
              @click="showLangMenu = false"
            >
              <span class="font-mono uppercase text-gray-400 dark:text-gray-500 font-semibold">{{ loc.locale }}</span>
              <span class="truncate">{{ getLocaleName(loc.locale) }}</span>
            </NuxtLink>
          </div>
        </div>
        </ClientOnly>

        <NuxtLink
          v-if="site?.shop"
          to="/checkout"
          class="relative flex items-center justify-center w-8 h-8 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
          :aria-label="cart.count.value ? `Basket, ${cart.count.value} ${cart.count.value === 1 ? 'item' : 'items'}` : 'Basket'"
        >
          <UIcon name="i-lucide-shopping-bag" class="w-4 h-4" />
          <ClientOnly>
            <span v-if="cart.count.value" class="absolute -top-1 -right-1 min-w-4 h-4 px-1 rounded-full bg-primary-500 text-[color:var(--nuxflow-on-primary,#0f172a)] text-[10px] leading-4 text-center font-semibold">{{ cart.count.value }}</span>
          </ClientOnly>
        </NuxtLink>
        <!-- Light/dark switch (Themes → Global appearance), only on a site that follows the
             visitor's system setting. Client-only: the server can't know the visitor's mode. -->
        <ClientOnly>
          <button
            v-if="site?.showColorToggle"
            type="button"
            class="flex items-center justify-center w-8 h-8 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
            :aria-label="colorMode.value === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'"
            @click="colorMode.preference = colorMode.value === 'dark' ? 'light' : 'dark'"
          >
            <UIcon :name="colorMode.value === 'dark' ? 'i-lucide-sun' : 'i-lucide-moon'" class="w-4 h-4" />
          </button>
        </ClientOnly>
        <NuxtLink
          v-if="site?.showSearch !== false"
          to="/search"
          class="flex items-center justify-center w-8 h-8 rounded-lg text-gray-500 dark:text-gray-400 hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
          aria-label="Search"
        >
          <UIcon name="i-lucide-search" class="w-4 h-4" />
        </NuxtLink>
        <ClientOnly>
          <NuxtLink
            v-if="loggedIn || site?.allowPublicRegistration"
            :to="loggedIn ? '/account' : `/login?redirect=${encodeURIComponent(route.fullPath === '/' ? '/account' : route.fullPath)}`"
            class="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-medium text-gray-600 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/5 hover:text-gray-900 dark:hover:text-white transition-colors"
          >
            <UIcon :name="loggedIn ? 'i-lucide-user' : 'i-lucide-log-in'" class="w-3.5 h-3.5" />
            <span>{{ loggedIn ? 'My account' : 'Sign in' }}</span>
          </NuxtLink>
        </ClientOnly>
        <!-- Mobile hamburger -->
        <button
          v-if="navItems.length"
          ref="mobileButton"
          type="button"
          :class="isCompact ? '' : 'lg:hidden'"
          class="flex items-center justify-center w-8 h-8 rounded-lg hover:bg-black/5 dark:hover:bg-white/5 transition-colors text-gray-600 dark:text-gray-400"
          :aria-label="mobileOpen ? t('closeMenu') : t('openMenu')"
          :aria-expanded="mobileOpen"
          aria-controls="site-mobile-menu"
          @click="mobileOpen = !mobileOpen"
        >
          <UIcon :name="mobileOpen ? 'i-lucide-x' : 'i-lucide-menu'" class="w-5 h-5" />
        </button>
      </div>
    </div>

    <!-- Mobile nav dropdown -->
    <Transition
      enter-active-class="transition-all duration-200 overflow-hidden"
      enter-from-class="max-h-0 opacity-0"
      enter-to-class="max-h-96 opacity-100"
      leave-active-class="transition-all duration-200 overflow-hidden"
      leave-from-class="max-h-96 opacity-100"
      leave-to-class="max-h-0 opacity-0"
    >
      <nav v-if="mobileOpen" id="site-mobile-menu" :aria-label="t('mainMenu')" :class="isCompact ? '' : 'lg:hidden'" class="site-mobile-menu border-t border-gray-200 dark:border-gray-700 py-3 space-y-1">
        <template v-for="item in navItems" :key="item.id">
          <p
            v-if="item.type === 'heading'"
            class="px-3 pt-3 pb-1 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400"
          >
            <PublicMenuLabel :link="item" />
          </p>
          <NuxtLink
            v-else-if="isButton(item)"
            :to="href(item)"
            :target="item.target"
            :rel="menuLinkRel(item)"
            :class="['w-full my-1', BUTTON_CLASS]"
          >
            <PublicMenuLabel :link="item" />
          </NuxtLink>
          <NuxtLink
            v-else
            :to="href(item)"
            :target="item.target"
            :rel="menuLinkRel(item)"
            :data-active-trail="childActive(item) || undefined"
            class="flex items-center gap-2 px-3 py-2.5 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/5 transition-colors aria-[current=page]:text-gray-900 dark:aria-[current=page]:text-white aria-[current=page]:bg-black/5 dark:aria-[current=page]:bg-white/5 data-[active-trail]:text-gray-900 dark:data-[active-trail]:text-white"
          >
            <PublicMenuLabel :link="item" />
            <UIcon v-if="item.target === '_blank'" name="i-lucide-external-link" class="w-3 h-3 text-gray-400 ml-auto" />
          </NuxtLink>
          <NuxtLink
            v-for="child in item.children"
            :key="child.id"
            :to="href(child)"
            :target="child.target"
            :rel="menuLinkRel(child)"
            class="flex items-center gap-2 pl-7 pr-3 py-2 rounded-lg text-sm text-gray-600 dark:text-gray-400 hover:bg-black/5 dark:hover:bg-white/5 transition-colors aria-[current=page]:text-gray-900 dark:aria-[current=page]:text-white aria-[current=page]:font-medium"
          >
            <PublicMenuLabel :link="child" />
            <UIcon v-if="child.target === '_blank'" name="i-lucide-external-link" class="w-3 h-3 text-gray-400 ml-auto" />
          </NuxtLink>
        </template>
        <ClientOnly>
          <NuxtLink
            v-if="loggedIn || site?.allowPublicRegistration"
            :to="loggedIn ? '/account' : `/login?redirect=${encodeURIComponent(route.fullPath === '/' ? '/account' : route.fullPath)}`"
            class="flex items-center gap-2 px-3 py-2.5 rounded-lg text-sm font-medium text-gray-700 dark:text-gray-300 hover:bg-black/5 dark:hover:bg-white/5 transition-colors"
          >
            <UIcon :name="loggedIn ? 'i-lucide-user' : 'i-lucide-log-in'" class="w-4 h-4" />
            {{ loggedIn ? 'My account' : 'Sign in' }}
          </NuxtLink>
        </ClientOnly>
      </nav>
    </Transition>
  </header>
</template>

<style scoped>
/* The drawer's links line up with the header row (max-w-6xl, px-4 / sm:px-6) on any width:
   with "Always use hamburger menu" on a desktop, they sat at the window's edge (QA GAP-013). */
.site-mobile-menu {
  padding-inline: max(1rem, calc((100% - 72rem) / 2 + 1rem));
}
@media (min-width: 640px) {
  .site-mobile-menu {
    padding-inline: max(1.5rem, calc((100% - 72rem) / 2 + 1.5rem));
  }
}
</style>

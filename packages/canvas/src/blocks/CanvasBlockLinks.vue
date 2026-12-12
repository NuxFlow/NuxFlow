<script setup lang="ts">
import { computed, inject, watch } from 'vue'
import type { SpacingValue } from '../types'
import { spacingToCss } from '../utils/spacing'
import { useCanvasHost, type CanvasMenuLink } from '../host'
import { useBlockData } from '../composables/useBlockData'
import { canvasApiKey } from '../editor/canvasApi'

// Theme hooks: .canvas-links[data-layout="row|list|buttons"], .canvas-links-heading,
// .canvas-links-group (a heading's links in the list layout).
// Shows a menu from Admin → Navigation inside a page, e.g. a menu with no place on the site
// used as a services index or a row of section links. Edited in Navigation, not here.

const props = withDefaults(defineProps<{
  menuId?: string
  title?: string
  layout?: 'row' | 'list' | 'buttons'
  align?: 'left' | 'center' | 'right'
  bgColor?: string
  textColor?: string
  padding?: SpacingValue
}>(), {
  menuId: '',
  title: '',
  layout: 'row',
  align: 'left',
  bgColor: '',
  textColor: '',
  padding: undefined,
})

const host = useCanvasHost()
const inEditor = inject(canvasApiKey, null) !== null

const menu = useBlockData<CanvasMenuLink[] | null>(
  () => `links:${props.menuId}`,
  async () => (props.menuId && host.loadMenu ? await host.loadMenu(props.menuId) : null),
)
watch(menu.error, (err) => { if (err) console.error('Failed to load the menu:', err) })
const items = computed(() => menu.data.value ?? [])

// Row and buttons are one line of links: a heading's links take its place there.
const flatLinks = computed(() => items.value.flatMap(i => (i.href ? [i, ...(i.children ?? [])] : (i.children ?? []))))

const justify = computed(() => ({ left: 'justify-start', center: 'justify-center', right: 'justify-end' })[props.align] ?? 'justify-start')

const containerStyle = computed(() => ({
  backgroundColor: props.bgColor || undefined,
  color: props.textColor || undefined,
  padding: spacingToCss(props.padding, '32px 24px'),
}))
</script>

<template>
  <!-- Visitors get nothing, not an empty padded box, when there are no links (QA GAP-009). -->
  <section v-if="inEditor || items.length" class="canvas-links" :data-layout="layout" :style="containerStyle">
    <div class="max-w-6xl mx-auto">
      <h2 v-if="title" class="canvas-links-heading text-2xl font-bold mb-4" :class="{ 'text-center': align === 'center', 'text-right': align === 'right' }">{{ title }}</h2>

      <p v-if="inEditor && !menuId" class="text-sm opacity-60 border border-dashed rounded-lg p-4 text-center">
        Choose a menu in this block's settings. Make or change menus in Admin → Navigation.
      </p>
      <p v-else-if="inEditor && menuId && !menu.pending.value && !menu.data.value" class="text-sm opacity-60 border border-dashed rounded-lg p-4 text-center">
        That menu has been deleted, or has nothing published in it yet.
      </p>

      <!-- A list: headings over their links, one level deep -->
      <ul v-else-if="layout === 'list'" class="space-y-2" :class="{ 'text-center': align === 'center', 'text-right': align === 'right' }">
        <li v-for="item in items" :key="item.id">
          <a v-if="item.href" :href="item.href" :target="item.target" :rel="item.rel || (item.target === '_blank' ? 'noopener noreferrer' : undefined)" class="inline-flex items-center gap-2 font-medium hover:underline">
            <UIcon v-if="item.icon" :name="`i-lucide-${item.icon}`" class="size-4 shrink-0" aria-hidden="true" />
            {{ item.label }}
          </a>
          <p v-else class="text-sm font-semibold uppercase tracking-wide opacity-70 pt-2">{{ item.label }}</p>
          <ul v-if="item.children?.length" class="canvas-links-group mt-2 space-y-1.5" :class="item.href ? 'pl-4' : ''">
            <li v-for="child in item.children" :key="child.id">
              <a :href="child.href" :target="child.target" :rel="child.rel || (child.target === '_blank' ? 'noopener noreferrer' : undefined)" class="inline-flex items-center gap-2 hover:underline">
                <UIcon v-if="child.icon" :name="`i-lucide-${child.icon}`" class="size-4 shrink-0" aria-hidden="true" />
                {{ child.label }}
              </a>
            </li>
          </ul>
        </li>
      </ul>

      <!-- A row of links, or of buttons -->
      <ul v-else class="flex flex-wrap items-center gap-x-6 gap-y-3" :class="[justify, layout === 'buttons' ? 'gap-x-3' : '']">
        <li v-for="link in flatLinks" :key="link.id">
          <a
            :href="link.href"
            :target="link.target"
            :rel="link.rel || (link.target === '_blank' ? 'noopener noreferrer' : undefined)"
            class="inline-flex items-center gap-2"
            :class="layout === 'buttons'
              ? 'px-4 py-2 rounded-lg font-semibold bg-primary-500 hover:bg-primary-600 text-[color:var(--nuxflow-on-primary,#0f172a)] transition-colors'
              : 'font-medium hover:underline'"
          >
            <UIcon v-if="link.icon" :name="`i-lucide-${link.icon}`" class="size-4 shrink-0" aria-hidden="true" />
            {{ link.label }}
          </a>
        </li>
      </ul>
    </div>
  </section>
</template>

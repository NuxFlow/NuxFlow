<script setup lang="ts">
import type { CanvasBlockData } from '@nuxflow/canvas'

defineProps<{ blocks: CanvasBlockData[] }>()

const { resolve } = useBlockRegistry()

// Intercept same-origin page links inside Canvas blocks (including rich-text HTML and
// CTA buttons) so navigating between pages uses Nuxt's client router instead of a full
// page reload, while leaving external URLs, new-tab clicks, downloads and feeds native.
function onLinkClick(e: MouseEvent) {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  const anchor = (e.target as HTMLElement | null)?.closest('a')
  if (!anchor || anchor.hasAttribute('download')) return
  if (anchor.target && anchor.target !== '_self') return
  const to = resolveInternalLink(anchor.getAttribute('href'), window.location.origin)
  if (!to) return
  e.preventDefault()
  void navigateTo(to)
}
</script>

<template>
  <div class="nux-blocks" @click="onLinkClick">
    <template v-for="block in blocks" :key="block.id">
      <!--
        Bundled blocks: resolve() returns a component on both server and client —
        rendered normally, fully SSR'd.

        Dynamic plugin blocks: resolve() returns undefined during SSR (plugins load
        client-side only). Wrapping in ClientOnly means the server emits the
        #fallback skeleton and the client takes over after dynamic plugins load,
        avoiding a hydration mismatch.
      -->
      <NuxBlockResolved v-if="resolve(block.type)" :block="block" />
      <ClientOnly v-else>
        <NuxBlockResolved :block="block" />
        <template #fallback>
          <div class="animate-pulse bg-gray-100 dark:bg-gray-800 rounded-lg h-16" />
        </template>
      </ClientOnly>
    </template>
  </div>
</template>

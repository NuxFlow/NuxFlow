<script setup lang="ts">
import type { SiteSettingsResponse } from '#shared/lib/site-settings-types'
// Structural theming: CSS themes can restyle fixed markup but can't replace it — a
// dynamic plugin can register a block (same registry Canvas blocks use) and be
// designated here to own the header/footer chrome instead. See app/layouts/default.vue.
const { run, isRunning } = useAdminAction()

const { data: settingsData, refresh: refreshSettings } = await useFetch<SiteSettingsResponse>('/api/v1/settings')

// Nuxt UI's <USelect>/<SelectItem> reserves the empty string internally for "no
// selection / show placeholder" and throws at runtime if an actual item uses '' as its
// value ("A <SelectItem /> must have a value prop that is not an empty string") — that
// uncaught error was breaking interactivity for the rest of this page, not just this
// select. Use a real sentinel for "built-in default" instead, and translate it to/from
// null at the settings boundary.
const DEFAULT_LAYOUT_BLOCK = '__default__'

const layout = reactive({
  headerBlockId: DEFAULT_LAYOUT_BLOCK,
  footerBlockId: DEFAULT_LAYOUT_BLOCK,
})

watch(settingsData, (d) => {
  if (!d) return
  const s = d.settings
  layout.headerBlockId = (s['layout.header_block'] as string) || DEFAULT_LAYOUT_BLOCK
  layout.footerBlockId = (s['layout.footer_block'] as string) || DEFAULT_LAYOUT_BLOCK
}, { immediate: true })

const { dynamicBlocks } = useBlockRegistry()
// Only plugin-registered blocks are offered — built-in Canvas blocks (Hero,
// Text, etc.) aren't meant for site-wide chrome.
// Plugin blocks load in the browser after the page, so a saved block can be missing from the
// list for a moment (or for good, if its plugin is off) — it's still listed, by its id, so the
// select never shows blank and a save doesn't quietly clear it.
const layoutBlockOptions = computed(() => {
  const options = [
    { label: 'Default (built-in)', value: DEFAULT_LAYOUT_BLOCK },
    ...dynamicBlocks().map(b => ({ label: b.name, value: b.id })),
  ]
  for (const saved of [layout.headerBlockId, layout.footerBlockId]) {
    if (!options.some(o => o.value === saved)) options.push({ label: `${saved} (not loaded)`, value: saved })
  }
  return options
})

const savingLayout = computed(() => isRunning('save'))

async function saveLayout() {
  await run(async () => {
    await $fetch<Record<string, unknown>>('/api/v1/settings', {
      method: 'PATCH',
      body: {
        settings: {
          'layout.header_block': layout.headerBlockId === DEFAULT_LAYOUT_BLOCK ? null : layout.headerBlockId,
          'layout.footer_block': layout.footerBlockId === DEFAULT_LAYOUT_BLOCK ? null : layout.footerBlockId,
        },
      },
    })
    await refreshSettings()
  }, { successTitle: 'Layout regions saved', errorTitle: "Couldn't save layout regions", key: 'save' })
}
</script>

<template>
  <UCard id="layout-regions" class="scroll-mt-20">
    <template #header>
      <p class="text-sm font-semibold text-gray-900 dark:text-white">Layout regions</p>
      <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">
        Let a dynamic plugin replace the header/footer chrome instead of just restyling it. Only plugins that register a block appear below — see the plugin development guide (<code class="font-mono text-[10px] bg-gray-100 dark:bg-gray-800 px-1 py-0.5 rounded">plugins.md</code>) to build one.
      </p>
    </template>

    <div class="space-y-5">
      <UFormField label="Header" hint="Renders instead of the built-in site header on every public page.">
        <USelect v-model="layout.headerBlockId" :items="layoutBlockOptions" class="w-full max-w-xs" />
      </UFormField>

      <UFormField label="Footer" hint="Renders instead of the built-in site footer on every public page.">
        <USelect v-model="layout.footerBlockId" :items="layoutBlockOptions" class="w-full max-w-xs" />
      </UFormField>

      <p v-if="dynamicBlocks().length === 0" class="text-xs text-gray-400">
        No plugins have registered a layout-capable block yet — install one to see it here.
      </p>
    </div>

    <template #footer>
      <div class="flex justify-end">
        <UButton :loading="savingLayout" @click="saveLayout">Save layout regions</UButton>
      </div>
    </template>
  </UCard>
</template>

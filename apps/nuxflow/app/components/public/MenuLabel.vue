<script setup lang="ts">
import { isMenuIcon, type MenuLink } from '#shared/lib/menu-types'

// A menu item's label, with its icon before it when it has one (header, footer and sidebar).
const props = defineProps<{ link: Pick<MenuLink, 'label' | 'icon'> }>()
const icon = computed(() => isMenuIcon(props.link.icon) ? `i-lucide-${props.link.icon}` : null)
</script>

<template>
  <span v-if="icon" class="nuxflow-menu-label inline-flex items-center gap-1.5">
    <UIcon :name="icon" class="nuxflow-menu-icon size-4 shrink-0" aria-hidden="true" />
    <span>{{ link.label }}</span>
  </span>
  <template v-else>{{ link.label }}</template>
</template>

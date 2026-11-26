<script setup lang="ts">
import { blockIdKey, blockVisibilityClasses, resolveDefinition, toComponentProps } from '@nuxflow/canvas'
import type { CanvasBlockData } from '@nuxflow/canvas'

const props = defineProps<{ block: CanvasBlockData }>()

// Lets a block refer to itself (e.g. the Gallery's download links) — see blockIdKey.
provide(blockIdKey, props.block.id)

const { resolve, getDefinition } = useBlockRegistry()
const visibilityClasses = computed(() => blockVisibilityClasses(props.block.props))

// Built-in canvas blocks carry their slot metadata in @nuxflow/canvas's own
// definitions; dynamic plugin blocks register it into the app-level registry
// instead — see resolveDefinition() in @nuxflow/canvas, shared with useCanvas.ts.
function slotsFor(type: string) {
  return resolveDefinition(type, { getDefinition })?.slots ?? []
}

function childrenFor(slotId: string): CanvasBlockData[] {
  return props.block.children?.[slotId] ?? []
}
</script>

<template>
  <component
    :is="resolve(block.type)"
    v-if="resolve(block.type)"
    v-bind="toComponentProps(block.props)"
    :class="visibilityClasses"
  >
    <template v-for="slot in slotsFor(block.type)" :key="slot.id" #[slot.id]>
      <NuxBlocks :blocks="childrenFor(slot.id)" />
    </template>
  </component>
</template>

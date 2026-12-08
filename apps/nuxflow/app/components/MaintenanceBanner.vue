<script setup lang="ts">
defineProps<{
  /** Stick to the top of the viewport on public pages while scrolling. */
  sticky?: boolean
}>()

const route = useRoute()
</script>

<template>
  <div
    role="status"
    class="bg-amber-500 text-amber-950 px-4 py-1.5 text-xs font-medium flex flex-wrap items-center justify-between gap-2"
    :class="sticky ? 'sticky top-0 z-50' : ''"
  >
    <div class="flex items-center gap-2">
      <UIcon name="i-lucide-wrench" class="size-4 shrink-0" />
      <span><strong>Maintenance mode is on</strong> — visitors see a holding page. Only signed-in team members can view the live site.</span>
    </div>
    <NuxtLink
      v-if="route.path !== '/admin/settings'"
      to="/admin/settings"
      class="underline font-semibold hover:opacity-80 shrink-0"
    >
      Site settings →
    </NuxtLink>
  </div>
</template>

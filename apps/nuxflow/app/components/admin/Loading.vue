<script setup lang="ts">
// Placeholder for an admin page whose data loads after the page has opened (a `lazy`
// useFetch), so a click in the menu shows the new page at once.
withDefaults(defineProps<{ rows?: number }>(), { rows: 3 })
</script>

<template>
  <div class="space-y-4" role="status" data-testid="admin-loading">
    <span class="sr-only">Loading…</span>
    <USkeleton v-for="n in rows" :key="n" class="h-24 w-full rounded-xl" />
  </div>
</template>

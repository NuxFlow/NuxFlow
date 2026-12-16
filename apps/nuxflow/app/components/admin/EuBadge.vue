<script setup lang="ts">
import type { DataJurisdiction } from '#shared/lib/data-location'

// Marks a database (the control panel's or a pool's) whose data is stored in the EU.
// Nothing is shown for any other, or when it isn't known.
defineProps<{ location: DataJurisdiction | null | undefined }>()
</script>

<template>
  <UBadge
    v-if="location === 'eu'"
    color="info"
    variant="subtle"
    size="sm"
    class="whitespace-nowrap"
    title="Database, files and settings are stored in the EU"
    data-testid="eu-badge"
  >
    EU
  </UBadge>
</template>

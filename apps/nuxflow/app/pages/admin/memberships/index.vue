<script setup lang="ts">
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Memberships' })
</script>

<template>
  <MembershipsAdmin />
</template>

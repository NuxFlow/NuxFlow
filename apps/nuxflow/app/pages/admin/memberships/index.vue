<script setup lang="ts">
import MembershipsAdmin from '~/components/memberships/MembershipsAdmin.vue'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Memberships' })
</script>

<template>
  <MembershipsAdmin />
</template>

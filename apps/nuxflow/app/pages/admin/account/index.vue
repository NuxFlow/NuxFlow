<script setup lang="ts">
// Admin-shell version of "My account" so clicking your profile in the admin sidebar
// stays inside the admin layout (keeping the sidebar, header, and admin light/dark mode).
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'My account' })
</script>

<template>
  <AccountSiteAccount />
</template>

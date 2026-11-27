<script setup lang="ts">
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Themes' })
</script>

<template>
  <AdminPage title="Themes" width="wide">
    <AdminThemesThemeList />

    <div class="space-y-3">
      <h2 class="text-xs font-semibold text-muted uppercase tracking-wider">Appearance</h2>
      <AdminThemesAppearanceSection />
      <AdminThemesLayoutRegionsSection />
    </div>
  </AdminPage>
</template>

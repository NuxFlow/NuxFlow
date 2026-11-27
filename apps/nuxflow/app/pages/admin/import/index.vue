<script setup lang="ts">
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Import & backup' })

type Tab = 'wordpress' | 'other' | 'restore' | 'backup'
const activeTab = ref<Tab>('backup')

const tabs: { key: Tab; label: string; icon: string }[] = [
  { key: 'backup', label: 'Backup', icon: 'i-lucide-download' },
  { key: 'restore', label: 'Restore', icon: 'i-lucide-upload' },
  { key: 'wordpress', label: 'WordPress import', icon: 'i-lucide-arrow-right-left' },
  { key: 'other', label: 'Ghost / Markdown / CSV', icon: 'i-lucide-file-input' },
]
</script>

<template>
  <AdminPage
    title="Import & backup"
    description="Back up your site, schedule automatic snapshots, restore, or import from WordPress, Squarespace, Ghost, Medium, Substack, Markdown or CSV."
    width="default"
  >
    <AdminSectionTabs v-model="activeTab" :tabs="tabs">
      <AdminImportBackupTab v-if="activeTab === 'backup'" />
      <AdminImportRestoreTab v-else-if="activeTab === 'restore'" />
      <AdminImportWordpressTab v-else-if="activeTab === 'wordpress'" />
      <AdminImportOtherTab v-else-if="activeTab === 'other'" />
    </AdminSectionTabs>
  </AdminPage>
</template>

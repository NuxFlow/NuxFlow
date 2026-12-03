<script setup lang="ts">
// Plain-language "where do my files go?" status for Settings → Media. Re-checks after every
// settings save, since saving a provider is what connects storage.
const props = defineProps<{ saving: boolean }>()

const { data: status, refresh } = await useFetch<{ provider: string | null, hasStorage: boolean, servedByWorker: boolean }>('/api/v1/media/storage-status', { server: false })
watch(() => props.saving, (now, before) => {
  if (before && !now) refresh()
})

const PROVIDER_LABELS: Record<string, string> = {
  cloudflare: 'Cloudflare Images',
  r2: 'Cloudflare R2',
}
const providerLabel = computed(() => PROVIDER_LABELS[status.value?.provider ?? ''] ?? status.value?.provider ?? '')
</script>

<template>
  <UCard v-if="status">
    <template #header>
      <div class="flex items-center gap-2">
        <UIcon :name="status.hasStorage ? 'i-lucide-hard-drive' : 'i-lucide-hard-drive-download'" class="w-4 h-4 text-primary-500" />
        <p class="text-sm font-semibold text-gray-900 dark:text-white">Where your files are stored</p>
      </div>
    </template>
    <div v-if="status.hasStorage" class="flex items-start gap-2 text-sm">
      <UIcon name="i-lucide-circle-check" class="w-4 h-4 mt-0.5 text-green-500 shrink-0" />
      <p class="text-gray-700 dark:text-gray-300">
        New uploads go to <strong>{{ providerLabel }}</strong><template v-if="status.servedByWorker">, served from this site's own address</template>.
        <span v-if="status.servedByWorker" class="block text-xs text-gray-500 mt-1">
          Optional: add a public URL for the bucket in the R2 section below so images load straight from R2.
        </span>
      </p>
    </div>
    <UAlert
      v-else
      icon="i-lucide-triangle-alert"
      color="error"
      variant="soft"
      title="No file storage connected yet"
      description="Images and files can't be uploaded until this site has file storage. The simplest fix: add the MEDIA_BUCKET R2 binding to wrangler.toml (see wrangler.toml.example) and redeploy — nothing else to fill in. Or set up Cloudflare Images below."
    />
  </UCard>
</template>

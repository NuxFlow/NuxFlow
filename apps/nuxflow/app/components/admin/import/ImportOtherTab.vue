<script setup lang="ts">
import {
  parseCsvImport,
  parseGhostExport,
  parseMarkdownFile,
  parseMediumOrSubstackHtml,
  type ImportedContentItem,
} from '#shared/lib/importers'
import { slugify } from '#shared/lib/slug'
import { chunk } from '#shared/lib/array'

type SourceKind = 'ghost' | 'markdown' | 'csv' | 'medium_substack'

const source = ref<SourceKind>('ghost')
const sources: Array<{ value: SourceKind; label: string; accept: string; multiple: boolean; help: string }> = [
  {
    value: 'ghost',
    label: 'Ghost (.json)',
    accept: '.json,application/json',
    multiple: false,
    help: 'Export from Ghost Settings → Labs → Export your content (.json). Imports posts, pages, tags, excerpts, SEO metadata, and feature images.',
  },
  {
    value: 'medium_substack',
    label: 'Medium / Substack (.html)',
    accept: '.html,.htm,text/html',
    multiple: true,
    help: 'Select one or more .html post files from your Medium export (posts/*.html) or Substack export (posts/*.html). For Substack metadata, you can also import posts.csv using the CSV option.',
  },
  {
    value: 'markdown',
    label: 'Markdown (.md)',
    accept: '.md,.markdown,text/markdown,text/plain',
    multiple: true,
    help: 'Select one or more .md files (YAML frontmatter supported: title, slug, date, status/draft, type, excerpt, tags, categories, image, seoTitle, seoDescription).',
  },
  {
    value: 'csv',
    label: 'CSV (.csv)',
    accept: '.csv,text/csv',
    multiple: false,
    help: 'Upload a .csv with columns like title, slug, content, excerpt, status, type, date, tags, categories, image (also supports Substack posts.csv).',
  },
]

const currentSource = computed(() => sources.find(s => s.value === source.value)!)
const parsedItems = ref<ImportedContentItem[]>([])
const parseError = ref('')
const importing = ref(false)
const progress = ref<{ done: number; total: number } | null>(null)
const result = ref<{ imported: number; skipped: number; tags: number; categories: number } | null>(null)

watch(source, () => {
  parsedItems.value = []
  parseError.value = ''
  result.value = null
  progress.value = null
})

async function onFiles(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files ?? [])
  parsedItems.value = []
  parseError.value = ''
  result.value = null
  if (!files.length) return

  try {
    const out: ImportedContentItem[] = []
    if (source.value === 'ghost') {
      out.push(...parseGhostExport(await files[0]!.text()))
    }
    else if (source.value === 'csv') {
      out.push(...parseCsvImport(await files[0]!.text()))
    }
    else if (source.value === 'markdown') {
      for (const f of files) out.push(parseMarkdownFile(f.name, await f.text()))
    }
    else if (source.value === 'medium_substack') {
      for (const f of files) out.push(parseMediumOrSubstackHtml(f.name, await f.text()))
    }
    if (!out.length) throw new Error('No importable posts or pages were found in the selected file(s).')
    parsedItems.value = out
  }
  catch (err) {
    parseError.value = err instanceof Error ? err.message : 'Could not read the selected file(s).'
  }
}

async function runImport() {
  if (!parsedItems.value.length) return
  importing.value = true
  parseError.value = ''
  result.value = null
  progress.value = { done: 0, total: parsedItems.value.length }

  try {
    const importId = crypto.randomUUID()

    // 1. Collect unique tags & categories and create them first
    const tagMap = new Map<string, string>()
    const catMap = new Map<string, string>()
    for (const item of parsedItems.value) {
      for (const t of item.tags) {
        const s = slugify(t)
        if (s && !tagMap.has(s)) tagMap.set(s, t)
      }
      for (const c of item.categories) {
        const s = slugify(c)
        if (s && !catMap.has(s)) catMap.set(s, c)
      }
    }

    const tagIds = new Map<string, string>()
    if (tagMap.size) {
      const res = await $fetch<{ ids: Record<string, string> }>('/api/v1/import/wordpress/terms', {
        method: 'POST',
        body: { importId, taxonomy: 'tag', terms: [...tagMap].map(([slug, name]) => ({ slug, name })) },
      })
      for (const [slug, id] of Object.entries(res.ids)) tagIds.set(slug, id)
    }

    const catIds = new Map<string, string>()
    if (catMap.size) {
      const res = await $fetch<{ ids: Record<string, string> }>('/api/v1/import/wordpress/terms', {
        method: 'POST',
        body: { importId, taxonomy: 'category', terms: [...catMap].map(([slug, name]) => ({ slug, name })) },
      })
      for (const [slug, id] of Object.entries(res.ids)) catIds.set(slug, id)
    }

    // 2. Send content items in batches of 20
    let imported = 0
    let skipped = 0
    for (const batch of chunk(parsedItems.value, 20)) {
      const res = await $fetch<{ imported: number; skipped: number }>('/api/v1/import/wordpress/items', {
        method: 'POST',
        body: {
          importId,
          items: batch.map(item => ({
            slug: item.slug,
            title: item.title,
            status: item.status,
            postType: item.postType,
            content: item.content,
            excerpt: item.excerpt,
            publishedAt: item.publishedAt,
            ogImage: item.ogImage,
            seoTitle: item.seoTitle ?? null,
            seoDescription: item.seoDescription ?? null,
            termIds: [
              ...item.tags.map(t => tagIds.get(slugify(t))).filter((id): id is string => Boolean(id)),
              ...item.categories.map(c => catIds.get(slugify(c))).filter((id): id is string => Boolean(id)),
            ],
          })),
        },
      })
      imported += res.imported
      skipped += res.skipped
      progress.value = { done: Math.min(progress.value.done + batch.length, progress.value.total), total: progress.value.total }
    }

    // 3. Finalize (rebuild search index & purge caches)
    const finishUrl: string = '/api/v1/import/wordpress/finish'
    await $fetch<Record<string, unknown>>(finishUrl, { method: 'POST', body: { importId } })
    result.value = { imported, skipped, tags: tagIds.size, categories: catIds.size }
    parsedItems.value = []
  }
  catch (err) {
    parseError.value = getErrorMessage(err, 'Import failed')
  }
  finally {
    importing.value = false
  }
}
</script>

<template>
  <UCard>
    <template #header>
      <div class="flex items-center gap-3">
        <div class="w-9 h-9 rounded-lg bg-primary-50 dark:bg-primary-900/30 flex items-center justify-center">
          <UIcon name="i-lucide-file-input" class="w-5 h-5 text-primary-600 dark:text-primary-400" />
        </div>
        <div>
          <p class="font-semibold text-sm text-gray-900 dark:text-white">Import from Ghost, Medium, Substack, Markdown or CSV</p>
          <p class="text-xs text-gray-400">Parsed in your browser and imported in safe batches; existing slugs are skipped</p>
        </div>
      </div>
    </template>

    <div class="space-y-4">
      <div class="flex flex-wrap gap-1.5">
        <UButton
          v-for="s in sources"
          :key="s.value"
          size="xs"
          :variant="source === s.value ? 'solid' : 'soft'"
          :color="source === s.value ? 'primary' : 'neutral'"
          @click="source = s.value"
        >
          {{ s.label }}
        </UButton>
      </div>

      <p class="text-xs text-gray-500">{{ currentSource.help }}</p>

      <div>
        <input
          :key="source"
          type="file"
          :accept="currentSource.accept"
          :multiple="currentSource.multiple"
          :disabled="importing"
          class="block w-full text-sm text-gray-600 dark:text-gray-300 file:mr-3 file:py-1.5 file:px-3 file:rounded-lg file:border-0 file:text-xs file:font-medium file:bg-primary-50 file:text-primary-700 hover:file:bg-primary-100 dark:file:bg-primary-900/30 dark:file:text-primary-300"
          @change="onFiles"
        >
      </div>

      <UAlert v-if="parseError" color="error" variant="soft" icon="i-lucide-circle-alert" :description="parseError" />

      <UAlert
        v-if="parsedItems.length"
        color="info"
        variant="soft"
        icon="i-lucide-file-check"
        :title="`Ready to import ${parsedItems.length} ${parsedItems.length === 1 ? 'item' : 'items'}`"
        :description="`Preview: ${parsedItems.slice(0, 3).map(i => i.title).join(', ')}${parsedItems.length > 3 ? ` and ${parsedItems.length - 3} more` : ''}.`"
      />

      <p v-if="importing && progress" class="text-xs text-gray-500">
        Importing {{ progress.done }} of {{ progress.total }}…
      </p>

      <UAlert
        v-if="result"
        color="success"
        variant="soft"
        icon="i-lucide-circle-check"
        title="Import complete"
        :description="`Imported ${result.imported} item(s), skipped ${result.skipped} existing slug(s), synced ${result.categories} category(ies) and ${result.tags} tag(s).`"
      />
    </div>

    <template #footer>
      <div class="flex justify-end">
        <UButton
          icon="i-lucide-upload"
          :loading="importing"
          :disabled="!parsedItems.length"
          @click="runImport"
        >
          Import {{ parsedItems.length || '' }} {{ parsedItems.length === 1 ? 'item' : 'items' }}
        </UButton>
      </div>
    </template>
  </UCard>
</template>

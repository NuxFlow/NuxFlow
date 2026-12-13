<script setup lang="ts">
import { parseWxr, replaceKnownUrls } from '#shared/lib/wxr-parser'
import {
  batchItems,
  buildTermSlugMap,
  buildWordPressMenus,
  buildWordPressRedirects,
  categoryParentLinks,
  collectImageUrls,
  resolveWordPressItemSlugs,
  summarizeWordPressExport,
  type WordPressExportSummary,
} from '#shared/lib/wordpress-import'
import { chunk } from '#shared/lib/array'

// The export is parsed here in the browser and sent to the server in small batches — terms,
// then media, then content (with comments/SEO/fields), then redirects & menus — so no single
// request ever exceeds Cloudflare's memory or D1 per-request query limits.

type Phase = 'reading' | 'terms' | 'media' | 'content' | 'extras' | 'finishing'

const wpFile = ref<File | null>(null)
const wpImporting = ref(false)
const createRedirects = ref(true)
const importComments = ref(true)
const importMenus = ref(true)

const wpResult = ref<{
  imported: number
  skipped: number
  categories: number
  tags: number
  mediaUploaded: number
  mediaFailed: number
  /** Each image that couldn't be copied, and why (QA GAP-019: only a count was shown). */
  mediaFailures: { url: string; error: string }[]
  comments: number
  redirects: number
  menus: number
  customTypes: number
} | null>(null)
const wpError = ref('')
const wpProgress = ref<{
  phase: Phase
  mediaDone: number
  mediaTotal: number
  mediaFailed: number
  contentDone: number
  contentTotal: number
} | null>(null)

// Read and summarised as soon as a file is chosen, so the person sees what's in it before
// anything is imported (QA GAP-019). The import then uses the same parsed copy.
const NOT_AN_EXPORT = 'No posts, pages, categories, tags, or menus were found. Check this is a WordPress export file (Tools → Export).'
const parsedExport = shallowRef<ReturnType<typeof parseWxr> | null>(null)
const wpSummary = ref<WordPressExportSummary | null>(null)
const wpReading = ref(false)
const TYPE_LABELS: Record<string, [string, string]> = { post: ['post', 'posts'], page: ['page', 'pages'] }
function typeLabel(type: string, count: number): string {
  const [one, many] = TYPE_LABELS[type] ?? [`“${type}” item`, `“${type}” items`]
  return `${count} ${count === 1 ? one : many}`
}

async function onWpFile(e: Event) {
  const input = e.target as HTMLInputElement
  wpFile.value = input.files?.[0] ?? null
  wpResult.value = null
  wpError.value = ''
  wpProgress.value = null
  parsedExport.value = null
  wpSummary.value = null
  if (!wpFile.value) return
  wpReading.value = true
  try {
    const parsed = parseWxr(await wpFile.value.text())
    if (parsed.items.length === 0 && parsed.categories.size === 0 && parsed.tags.size === 0 && parsed.menus.length === 0) {
      wpError.value = NOT_AN_EXPORT
      return
    }
    parsedExport.value = parsed
    wpSummary.value = summarizeWordPressExport(parsed)
  }
  catch {
    wpError.value = 'This file couldn\'t be read. Check it\'s the .xml file from WordPress → Tools → Export.'
  }
  finally {
    wpReading.value = false
  }
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

// Set once a step has reached the server, so a file that never parsed doesn't say
// "anything already imported has been kept" (QA GAP-019).
let stepsSent = false
async function step<T extends object>(url: string, body: Record<string, unknown>): Promise<T> {
  stepsSent = true
  for (let attempt = 1; ; attempt++) {
    try {
      return await $fetch<Record<string, unknown>>(url, { method: 'POST', body }) as T
    }
    catch (err: unknown) {
      const e = err as { statusCode?: number; data?: { message?: string }; message?: string }
      const status = e.statusCode ?? 0
      if ((status >= 400 && status < 500) || attempt >= 3) {
        throw new Error(e.data?.message || e.message || 'Import failed', { cause: err })
      }
      await sleep(attempt * 2000)
    }
  }
}

async function importTerms(
  importId: string,
  taxonomy: 'category' | 'tag',
  terms: { slug: string; name: string; description?: string | null }[],
): Promise<Map<string, string>> {
  const ids = new Map<string, string>()
  for (const part of terms.length ? chunk(terms, 200) : [[]]) {
    const res = await step<{ ids: Record<string, string> }>('/api/v1/import/wordpress/terms', { importId, taxonomy, terms: part })
    for (const [slug, id] of Object.entries(res.ids)) ids.set(slug, id)
  }
  return ids
}

async function runWpImport() {
  if (!wpFile.value) return
  wpImporting.value = true
  stepsSent = false
  wpError.value = ''
  wpResult.value = null
  wpProgress.value = { phase: 'reading', mediaDone: 0, mediaTotal: 0, mediaFailed: 0, contentDone: 0, contentTotal: 0 }
  const progress = wpProgress.value
  const mediaFailures: { url: string; error: string }[] = []

  try {
    const parsed = parsedExport.value ?? parseWxr(await wpFile.value.text())
    if (parsed.items.length === 0 && parsed.categories.size === 0 && parsed.tags.size === 0 && parsed.menus.length === 0) {
      throw new Error(NOT_AN_EXPORT)
    }
    const importId = crypto.randomUUID()
    const imageUrls = collectImageUrls(parsed)
    progress.mediaTotal = imageUrls.length
    progress.contentTotal = parsed.items.length

    if (imageUrls.length > 0) {
      const storage = await $fetch<{ hasStorage: boolean }>('/api/v1/media/storage-status')
      if (!storage.hasStorage) {
        throw new Error('This export has images, and this site has no file storage to copy them into. Add an R2 bucket (the MEDIA_BUCKET binding in wrangler.toml), redeploy, then run the import again.')
      }
    }

    // 1. Categories (with descriptions + parents) and tags (with descriptions).
    progress.phase = 'terms'
    const catSlugs = buildTermSlugMap([...parsed.categories].map(([nicename, cat]) => [nicename, cat.name]))
    const tagSlugs = buildTermSlugMap([...parsed.tags])
    const catIds = await importTerms(importId, 'category', [...parsed.categories].map(([nicename, cat]) => ({
      slug: catSlugs.get(nicename)!,
      name: cat.name.slice(0, 200),
      description: cat.description?.slice(0, 2000) ?? null,
    })))
    const tagIds = await importTerms(importId, 'tag', [...parsed.tags].map(([nicename, name]) => ({
      slug: tagSlugs.get(nicename)!,
      name: name.slice(0, 200),
      description: parsed.tagDescriptions.get(nicename)?.slice(0, 2000) ?? null,
    })))
    for (const links of chunk(categoryParentLinks(parsed.categories, catSlugs), 200)) {
      await step('/api/v1/import/wordpress/term-parents', { importId, links })
    }

    // 2. Media (with alt text, captions, and automatic dimension detection on the server).
    progress.phase = 'media'
    const metaByUrl = new Map<string, { altText?: string | null; caption?: string | null }>()
    for (const att of parsed.attachments) {
      if (att.altText || att.caption) {
        metaByUrl.set(att.url, { altText: att.altText, caption: att.caption })
      }
    }
    const urlMap = new Map<string, string>()
    for (const urls of chunk(imageUrls, 5)) {
      const batchMeta: Record<string, { altText?: string | null; caption?: string | null }> = {}
      for (const u of urls) {
        const m = metaByUrl.get(u)
        if (m) batchMeta[u] = m
      }
      const res = await step<{ results: ({ url: string; localUrl: string } | { url: string; error: string })[] }>(
        '/api/v1/import/wordpress/media',
        { importId, urls, ...(Object.keys(batchMeta).length ? { meta: batchMeta } : {}) },
      )
      for (const r of res.results) {
        if ('localUrl' in r) urlMap.set(r.url, r.localUrl)
        else {
          progress.mediaFailed++
          mediaFailures.push({ url: r.url, error: r.error })
        }
      }
      progress.mediaDone += urls.length
    }

    // 3. Posts, pages (with hierarchy), custom post types, SEO, custom fields, authors, and comments.
    progress.phase = 'content'
    const attachmentUrlByPostId = new Map<string, string>()
    for (const att of parsed.attachments) {
      if (att.postId) attachmentUrlByPostId.set(att.postId, urlMap.get(att.url) ?? att.url)
    }
    const resolvedSlugs = resolveWordPressItemSlugs(parsed.items)
    const items = parsed.items.map((item, i) => {
      const author = item.authorLogin ? parsed.authors.get(item.authorLogin) : undefined
      const socialImage = item.seo.socialImage ? (urlMap.get(item.seo.socialImage) ?? item.seo.socialImage) : null
      return {
        slug: resolvedSlugs[i]!,
        title: item.title.slice(0, 500),
        status: item.status,
        visibility: item.visibility,
        password: item.password,
        postType: item.postType,
        content: replaceKnownUrls(item.content, urlMap),
        excerpt: item.excerpt.slice(0, 20_000),
        publishedAt: item.publishedAt,
        ogImage: item.featuredImageId ? (attachmentUrlByPostId.get(item.featuredImageId) ?? null) : null,
        authorEmail: author?.email || null,
        authorName: author?.displayName || item.authorLogin || null,
        seoTitle: item.seo.seoTitle ?? null,
        seoDescription: item.seo.seoDescription ?? null,
        focusKeyword: item.seo.focusKeyword ?? null,
        canonicalUrl: item.seo.canonicalUrl ?? null,
        socialImage,
        metaRobots: item.seo.metaRobots ?? null,
        fields: Object.keys(item.customFields).length > 0 ? item.customFields : null,
        comments: importComments.value ? item.comments : [],
        termIds: [...new Set([
          ...item.categories.map(n => catIds.get(catSlugs.get(n) ?? '')),
          ...item.tags.map(n => tagIds.get(tagSlugs.get(n) ?? '')),
        ].filter((id): id is string => Boolean(id)))],
      }
    })

    let imported = 0
    let skipped = 0
    let commentsTotal = 0
    let customTypesTotal = 0
    for (const batch of batchItems(items, 20, 1_500_000)) {
      const res = await step<{ imported: number; skipped: number; commentsImported?: number; customTypesCreated?: number }>(
        '/api/v1/import/wordpress/items',
        { importId, items: batch },
      )
      imported += res.imported
      skipped += res.skipped
      commentsTotal += res.commentsImported ?? 0
      customTypesTotal += res.customTypesCreated ?? 0
      progress.contentDone += batch.length
    }

    // 4. 301 Redirects (/YYYY/MM/DD/slug & /?p=123) and Navigation Menus.
    progress.phase = 'extras'
    let redirectsTotal = 0
    let menusTotal = 0
    const redirectPlans = createRedirects.value ? buildWordPressRedirects(parsed.items, resolvedSlugs) : []
    const menuPlans = importMenus.value ? buildWordPressMenus(parsed, resolvedSlugs) : []

    for (const redBatch of chunk(redirectPlans, 150)) {
      const res = await step<{ redirectsCreated: number; menusCreated: number }>(
        '/api/v1/import/wordpress/extras',
        { importId, redirects: redBatch },
      )
      redirectsTotal += res.redirectsCreated
    }
    if (menuPlans.length > 0) {
      const res = await step<{ redirectsCreated: number; menusCreated: number }>(
        '/api/v1/import/wordpress/extras',
        { importId, menus: menuPlans },
      )
      menusTotal += res.menusCreated
    }

    progress.phase = 'finishing'
    await step('/api/v1/import/wordpress/finish', { importId })

    wpResult.value = {
      imported,
      skipped,
      categories: parsed.categories.size,
      tags: parsed.tags.size,
      mediaUploaded: imageUrls.length - progress.mediaFailed,
      mediaFailed: progress.mediaFailed,
      mediaFailures,
      comments: commentsTotal,
      redirects: redirectsTotal,
      menus: menusTotal,
      customTypes: customTypesTotal,
    }
    wpProgress.value = null
  }
  catch (e: unknown) {
    const message = e instanceof Error ? e.message : 'Import failed. Check the file format and try again.'
    wpError.value = stepsSent
      ? `${message} Anything already imported has been kept; running the import again will skip it and carry on.`
      : `${message} Nothing was imported.`
    wpProgress.value = null
  }
  finally {
    wpImporting.value = false
  }
}
</script>

<template>
  <UCard>
    <template #header>
      <div class="flex items-center gap-3">
        <div class="w-9 h-9 rounded-lg bg-blue-50 dark:bg-blue-900/30 flex items-center justify-center">
          <UIcon name="i-lucide-arrow-right-left" class="w-5 h-5 text-blue-600 dark:text-blue-400" />
        </div>
        <div>
          <p class="font-semibold text-sm text-gray-900 dark:text-white">WordPress &amp; Squarespace</p>
          <p class="text-xs text-gray-400">Import posts, pages, custom post types, SEO, comments, menus, media, and 301 redirects from a WordPress WXR export — Squarespace's WordPress-format XML export (Settings → Advanced → Import / Export → Export → WordPress) works here too.</p>
        </div>
      </div>
    </template>

    <div class="space-y-4">
      <UAlert
        icon="i-lucide-info"
        color="primary"
        variant="soft"
      >
        <template #title>
          <span class="text-primary-900 dark:text-primary-200 font-semibold">What gets imported</span>
        </template>
        <template #description>
          <span class="text-gray-800 dark:text-gray-200">
            Posts, hierarchical pages, custom post types, scheduled/private/pending/password-protected statuses, Yoast &amp; RankMath SEO metadata, custom fields, matching authors, categories &amp; tags (with descriptions), threaded comments, navigation menus, and 301 redirects from old WordPress URLs (<code>/YYYY/MM/DD/slug/</code> and <code>/?p=123</code>). Images are copied with their alt text, captions, and dimensions.
          </span>
        </template>
      </UAlert>

      <UFormField label="WordPress export file (.xml)">
        <div
          class="relative flex flex-col items-center justify-center gap-2 border-2 border-dashed border-gray-300 dark:border-gray-600 rounded-xl px-6 py-8 hover:border-primary-400 transition-colors cursor-pointer"
          @click="($refs.wpFileInput as HTMLInputElement).click()"
        >
          <UIcon name="i-lucide-upload-cloud" class="w-8 h-8 text-gray-400" />
          <p class="text-sm text-gray-500">
            <span v-if="wpFile" class="font-medium text-gray-900 dark:text-white">{{ wpFile.name }}</span>
            <span v-else>Click to select your WordPress export file</span>
          </p>
          <p v-if="!wpFile" class="text-xs text-gray-400">Export from WordPress: Tools → Export → All content</p>
          <input ref="wpFileInput" type="file" accept=".xml" class="sr-only" @change="onWpFile">
        </div>
      </UFormField>

      <p v-if="wpReading" class="text-sm text-gray-500 flex items-center gap-1.5">
        <UIcon name="i-lucide-loader-circle" class="w-3.5 h-3.5 animate-spin" /> Reading the export…
      </p>
      <div v-else-if="wpSummary && !wpProgress && !wpResult" class="rounded-xl border border-gray-200 dark:border-gray-700 p-4 space-y-2 text-sm" data-testid="wp-import-preview">
        <p class="font-medium text-gray-900 dark:text-white">In this file — nothing has been imported yet</p>
        <ul class="space-y-0.5 text-gray-700 dark:text-gray-300">
          <li v-if="wpSummary.types.length">
            {{ wpSummary.types.map(t => typeLabel(t.type, t.count)).join(', ') }}
            <span class="text-gray-500">({{ wpSummary.published }} published<template v-if="wpSummary.drafts">, {{ wpSummary.drafts }} draft{{ wpSummary.drafts === 1 ? '' : 's' }}</template><template v-if="wpSummary.scheduled">, {{ wpSummary.scheduled }} scheduled</template>)</span>
          </li>
          <li v-if="wpSummary.categories || wpSummary.tags">{{ wpSummary.categories }} categor{{ wpSummary.categories === 1 ? 'y' : 'ies' }}, {{ wpSummary.tags }} tag{{ wpSummary.tags === 1 ? '' : 's' }}</li>
          <li v-if="wpSummary.images">{{ wpSummary.images }} image{{ wpSummary.images === 1 ? '' : 's' }} to copy into your media library</li>
          <li v-if="wpSummary.comments">{{ wpSummary.comments }} comment{{ wpSummary.comments === 1 ? '' : 's' }}</li>
          <li v-if="wpSummary.menus">{{ wpSummary.menus }} menu{{ wpSummary.menus === 1 ? '' : 's' }}</li>
        </ul>
        <p v-if="wpSummary.sampleTitles.length" class="text-xs text-gray-500">
          Starts with: {{ wpSummary.sampleTitles.join(' · ') }}
        </p>
        <p class="text-xs text-gray-500">Pages whose address this site already uses are skipped, never overwritten.</p>
      </div>

      <div class="flex flex-wrap gap-4 text-sm">
        <label class="flex items-center gap-2 cursor-pointer">
          <input v-model="createRedirects" type="checkbox" class="rounded accent-primary-600">
          <span class="text-gray-700 dark:text-gray-300">Create 301 redirects from old WordPress URLs</span>
        </label>
        <label class="flex items-center gap-2 cursor-pointer">
          <input v-model="importComments" type="checkbox" class="rounded accent-primary-600">
          <span class="text-gray-700 dark:text-gray-300">Import comments</span>
        </label>
        <label class="flex items-center gap-2 cursor-pointer">
          <input v-model="importMenus" type="checkbox" class="rounded accent-primary-600">
          <span class="text-gray-700 dark:text-gray-300">Import navigation menus</span>
        </label>
      </div>

      <!-- Live progress -->
      <div v-if="wpProgress" class="rounded-xl border border-gray-200 dark:border-gray-700 p-4 space-y-3">
        <p v-if="wpProgress.phase === 'reading' || wpProgress.phase === 'terms' || wpProgress.phase === 'extras' || wpProgress.phase === 'finishing'" class="text-sm text-gray-600 dark:text-gray-300 flex items-center gap-1.5">
          <UIcon name="i-lucide-loader-circle" class="w-3.5 h-3.5 animate-spin" />
          {{ wpProgress.phase === 'reading' ? 'Reading the export file…' : wpProgress.phase === 'terms' ? 'Creating categories and tags…' : wpProgress.phase === 'extras' ? 'Creating redirects and menus…' : 'Finishing up…' }}
        </p>
        <!-- Media phase -->
        <div v-if="wpProgress.mediaTotal > 0">
          <div class="flex items-center justify-between text-sm mb-1.5">
            <span class="font-medium text-gray-700 dark:text-gray-300 flex items-center gap-1.5">
              <UIcon name="i-lucide-image" class="w-3.5 h-3.5" />
              Uploading images
            </span>
            <span class="text-gray-500 tabular-nums">{{ wpProgress.mediaDone }} / {{ wpProgress.mediaTotal }}</span>
          </div>
          <div class="w-full bg-gray-100 dark:bg-gray-800 rounded-full h-1.5">
            <div
              class="bg-primary-500 h-1.5 rounded-full transition-all duration-300"
              :style="{ width: `${Math.round((wpProgress.mediaDone / wpProgress.mediaTotal) * 100)}%` }"
            />
          </div>
          <p v-if="wpProgress.mediaFailed > 0" class="text-xs text-orange-500 mt-1">
            {{ wpProgress.mediaFailed }} image{{ wpProgress.mediaFailed === 1 ? '' : 's' }} could not be fetched and were skipped
          </p>
        </div>

        <!-- Content phase -->
        <div>
          <div class="flex items-center justify-between text-sm mb-1.5">
            <span class="font-medium text-gray-700 dark:text-gray-300 flex items-center gap-1.5">
              <UIcon name="i-lucide-file-text" class="w-3.5 h-3.5" />
              Importing content
            </span>
            <span v-if="wpProgress.phase === 'content' || wpProgress.phase === 'extras' || wpProgress.phase === 'finishing'" class="text-gray-500 tabular-nums">
              {{ wpProgress.contentDone }} / {{ wpProgress.contentTotal }}
            </span>
            <span v-else class="text-gray-400 text-xs">waiting…</span>
          </div>
          <div class="w-full bg-gray-100 dark:bg-gray-800 rounded-full h-1.5">
            <div
              class="bg-primary-500 h-1.5 rounded-full transition-all duration-300"
              :style="{ width: (wpProgress.phase === 'content' || wpProgress.phase === 'extras' || wpProgress.phase === 'finishing') && wpProgress.contentTotal > 0 ? `${Math.round((wpProgress.contentDone / wpProgress.contentTotal) * 100)}%` : '0%' }"
            />
          </div>
        </div>
      </div>

      <UAlert v-if="wpError" icon="i-lucide-circle-x" color="error" variant="soft" :description="wpError" />

      <UAlert
        v-if="wpResult"
        icon="i-lucide-circle-check"
        color="success"
        variant="soft"
        title="Import complete"
      >
        <template #description>
          <ul class="text-sm space-y-0.5 mt-1">
            <li>Content: {{ wpResult.imported }} imported<span v-if="wpResult.skipped">, {{ wpResult.skipped }} skipped (duplicate slugs)</span><span v-if="wpResult.customTypes"> · {{ wpResult.customTypes }} custom content type{{ wpResult.customTypes === 1 ? '' : 's' }} created</span></li>
            <li v-if="wpResult.categories || wpResult.tags">Taxonomy: {{ wpResult.categories }} categories, {{ wpResult.tags }} tags</li>
            <li v-if="wpResult.comments">Comments: {{ wpResult.comments }} imported</li>
            <li v-if="wpResult.redirects">Redirects: {{ wpResult.redirects }} 301 redirect{{ wpResult.redirects === 1 ? '' : 's' }} created</li>
            <li v-if="wpResult.menus">Menus: {{ wpResult.menus }} menu{{ wpResult.menus === 1 ? '' : 's' }} created</li>
            <li v-if="wpResult.mediaUploaded || wpResult.mediaFailed">
              Media: {{ wpResult.mediaUploaded }} image{{ wpResult.mediaUploaded === 1 ? '' : 's' }} uploaded to your library
              <span v-if="wpResult.mediaFailed" class="text-orange-500">, {{ wpResult.mediaFailed }} couldn't be copied</span>
            </li>
            <li v-if="wpResult.mediaFailures.length" class="text-orange-500">
              <details>
                <summary class="cursor-pointer">Which images, and why</summary>
                <p class="text-xs text-gray-500 mt-1">These posts still show the image from its old address. Upload it to Media and swap it in, or try the import again later.</p>
                <ul class="mt-1 space-y-0.5 text-xs">
                  <li v-for="f in wpResult.mediaFailures.slice(0, 50)" :key="f.url" class="break-all">{{ f.url }} — {{ f.error }}</li>
                  <li v-if="wpResult.mediaFailures.length > 50">…and {{ wpResult.mediaFailures.length - 50 }} more</li>
                </ul>
              </details>
            </li>
          </ul>
        </template>
      </UAlert>
    </div>

    <template #footer>
      <div class="flex items-center justify-between">
        <p class="text-xs text-gray-400">Duplicate slugs are skipped automatically</p>
        <UButton
          :loading="wpImporting"
          :disabled="!wpFile || wpReading || (!parsedExport && Boolean(wpError))"
          icon="i-lucide-upload"
          @click="runWpImport"
        >
          Import
        </UButton>
      </div>
    </template>
  </UCard>
</template>

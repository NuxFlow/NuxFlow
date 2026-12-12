<script setup lang="ts">
import type { RevisionDetail, RevisionKind, RevisionSummary } from '#shared/lib/editor-types'
import { diffCanvasBlocks, diffLines, diffSnapshots, extractReadableLines, isCanvasContent } from '#shared/lib/revision-diff'
import { renderTipTap } from '#shared/lib/render-tiptap'

const props = defineProps<{ contentId: string; canEdit?: boolean; /** Bumped by each save, so the list shows it (QA GAP-004). */ savedVersion?: number | null }>()
const emit = defineEmits<{ restored: [] }>()

const { data, refresh } = await useFetch<{ revisions?: RevisionSummary[] }>(() => `/api/v1/content/${props.contentId}/revisions`)
const revisions = computed(() => data.value?.revisions ?? [])
watch(() => props.savedVersion, (v, old) => { if (v !== old) void refresh() })
// Opened from the editor's Revisions button: bring it into view (it sits at the bottom of the sidebar).
const root = useTemplateRef<{ $el?: HTMLElement }>('root')
onMounted(() => root.value?.$el?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' }))
const { run, isRunning } = useAdminAction()
const { confirm } = useConfirm()
const { can } = useSiteRole()

// ── Named checkpoint ──────────────────────────────────────────────────────────
const showCheckpointForm = ref(false)
const checkpointNote = ref('')

async function createCheckpoint() {
  const summary = checkpointNote.value.trim()
  if (!summary) return
  const ok = await run(async () => {
    await $fetch(`/api/v1/content/${props.contentId}/revisions`, {
      method: 'POST',
      body: { summary },
    })
    checkpointNote.value = ''
    showCheckpointForm.value = false
    await refresh()
    return true
  }, { successTitle: 'Checkpoint saved', errorTitle: "Couldn't save checkpoint", key: 'checkpoint' })
  if (!ok) return
}

// ── Preview & Diff modal ──────────────────────────────────────────────────────
const showModal = ref(false)
const loadingDetail = ref(false)
const detail = ref<RevisionDetail | null>(null)
const activeTab = ref<'diff' | 'preview'>('diff')
const restoreScope = ref<'full' | 'content'>('full')

async function openRevision(rev: RevisionSummary) {
  showModal.value = true
  loadingDetail.value = true
  detail.value = null
  activeTab.value = 'diff'
  restoreScope.value = rev.hasSnapshot ? 'full' : 'content'
  try {
    detail.value = await $fetch<RevisionDetail>(`/api/v1/content/${props.contentId}/revisions/${rev.id}`)
  } catch {
    showModal.value = false
  } finally {
    loadingDetail.value = false
  }
}

const isCanvas = computed(() => detail.value ? (isCanvasContent(detail.value.content) || isCanvasContent(detail.value.current.content)) : false)

const lineDiff = computed(() => {
  if (!detail.value || isCanvas.value) return []
  return diffLines(
    extractReadableLines(detail.value.content),
    extractReadableLines(detail.value.current.content),
  )
})

const canvasDiff = computed(() => {
  if (!detail.value || !isCanvas.value) return []
  return diffCanvasBlocks(detail.value.content, detail.value.current.content)
})

const metaDiff = computed(() => {
  if (!detail.value) return []
  return diffSnapshots(
    detail.value.snapshot,
    detail.value.current.snapshot,
    detail.value.termNames,
    detail.value.current.termNames,
  )
})

const previewHtml = computed(() => {
  if (!detail.value || isCanvas.value) return ''
  return renderTipTap(detail.value.content)
})

const previewCanvasBlocks = computed(() => {
  if (!detail.value || !isCanvasContent(detail.value.content)) return []
  return detail.value.content.blocks
})

function kindMeta(kind: RevisionKind): { label: string; color: 'success' | 'primary' | 'neutral' | 'warning' } {
  switch (kind) {
    case 'publish': return { label: 'Published', color: 'success' }
    case 'restore': return { label: 'Before restore', color: 'warning' }
    case 'autosave': return { label: 'Autosave', color: 'neutral' }
    default: return { label: 'Saved', color: 'primary' }
  }
}

function authorLabel(rev: Pick<RevisionSummary, 'authorName' | 'authorEmail'>): string {
  return rev.authorName || rev.authorEmail || 'Unknown'
}

async function restore(revisionId: string, scope: 'full' | 'content' = 'full') {
  const scopeDesc = scope === 'full'
    ? "Title, body, SEO, custom fields, and tags will revert to this version. What's there now is kept in history so you can switch back."
    : "Only the title and body will revert to this version (SEO, custom fields, and tags stay as they are). What's there now is kept in history."
  const ok = await confirm({
    title: 'Restore this version?',
    description: scopeDesc,
    confirmLabel: 'Restore',
  })
  if (!ok) return
  const done = await run(async () => {
    const res = await $fetch<{ toWorkingCopy?: boolean }>(`/api/v1/content/${props.contentId}/revisions/${revisionId}/restore`, {
      method: 'POST',
      body: { scope },
    })
    emit('restored')
    await refresh()
    return res
  }, {
    // On a live page the old version goes into the unpublished changes, not onto the site.
    successTitle: res => res.toWorkingCopy ? 'Restored into your changes. Press Update to put it on the site.' : 'Revision restored',
    errorTitle: "Couldn't restore revision",
    key: revisionId,
  })
  if (done) showModal.value = false
}
</script>

<template>
  <UCard ref="root" data-testid="revision-history">
    <div class="space-y-3">
      <div class="flex items-center justify-between gap-2">
        <p class="text-xs font-semibold text-gray-500 dark:text-gray-400 uppercase tracking-wide">Revision history</p>
        <UButton
          v-if="can('author') && canEdit !== false"
          size="xs"
          variant="ghost"
          icon="i-lucide-bookmark-plus"
          @click="showCheckpointForm = !showCheckpointForm"
        >
          Checkpoint
        </UButton>
      </div>

      <form v-if="showCheckpointForm" class="flex items-center gap-1.5" @submit.prevent="createCheckpoint">
        <UInput
          v-model="checkpointNote"
          size="xs"
          placeholder="Name this version (e.g. Before promo)…"
          maxlength="200"
          class="flex-1"
        />
        <UButton type="submit" size="xs" :loading="isRunning('checkpoint')" :disabled="!checkpointNote.trim()">Save</UButton>
      </form>

      <div v-if="revisions.length" class="space-y-1 max-h-96 overflow-y-auto pr-0.5">
        <div
          v-for="rev in revisions"
          :key="rev.id"
          class="flex items-start justify-between gap-2 p-2 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800/70 transition-colors cursor-pointer group"
          @click="openRevision(rev)"
        >
          <div class="min-w-0 flex-1 space-y-0.5">
            <div class="flex items-center gap-1.5 flex-wrap">
              <p class="text-sm font-medium text-gray-800 dark:text-gray-200 truncate max-w-44">{{ rev.title }}</p>
              <UBadge :color="kindMeta(rev.kind).color" variant="subtle" size="xs">
                {{ kindMeta(rev.kind).label }}
              </UBadge>
            </div>
            <p class="text-xs text-gray-500 dark:text-gray-400">
              {{ authorLabel(rev) }} · {{ formatLocalDateTime(rev.createdAt) }}
            </p>
            <p v-if="rev.summary && rev.summary !== 'Autosave'" class="text-xs text-gray-600 dark:text-gray-300 truncate">
              {{ rev.summary }}
            </p>
          </div>
          <UButton
            size="xs"
            variant="ghost"
            color="neutral"
            icon="i-lucide-eye"
            aria-label="Preview and compare"
            title="Preview and compare"
            class="opacity-70 group-hover:opacity-100 shrink-0"
            @click.stop="openRevision(rev)"
          />
        </div>
      </div>
      <p v-else class="text-xs text-gray-400 py-2">No revisions yet</p>
    </div>
  </UCard>

  <UModal v-model:open="showModal" title="Revision preview &amp; compare" :ui="{ content: 'sm:max-w-3xl' }">
    <template #body>
      <div v-if="loadingDetail" class="py-12 text-center text-sm text-gray-400">
        Loading revision…
      </div>
      <div v-else-if="detail" class="space-y-4">
        <div class="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-gray-200 dark:border-gray-800">
          <div class="space-y-0.5">
            <div class="flex items-center gap-2">
              <span class="font-semibold text-gray-900 dark:text-white">{{ detail.title }}</span>
              <UBadge :color="kindMeta(detail.kind).color" variant="subtle" size="xs">
                {{ kindMeta(detail.kind).label }}
              </UBadge>
            </div>
            <p class="text-xs text-gray-500">
              Saved by {{ authorLabel(detail) }} on {{ formatLocalDateTime(detail.createdAt) }}
              <template v-if="detail.summary && detail.summary !== 'Autosave'"> · {{ detail.summary }}</template>
            </p>
          </div>
          <div class="flex items-center gap-1 rounded-lg border border-gray-200 dark:border-gray-700 p-0.5">
            <UButton size="xs" :variant="activeTab === 'diff' ? 'soft' : 'ghost'" :color="activeTab === 'diff' ? 'primary' : 'neutral'" @click="activeTab = 'diff'">
              Changes vs current
            </UButton>
            <UButton size="xs" :variant="activeTab === 'preview' ? 'soft' : 'ghost'" :color="activeTab === 'preview' ? 'primary' : 'neutral'" @click="activeTab = 'preview'">
              Preview
            </UButton>
          </div>
        </div>

        <!-- Diff view -->
        <div v-if="activeTab === 'diff'" class="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
          <!-- Title diff -->
          <div v-if="detail.title !== detail.current.title" class="rounded-lg border border-gray-200 dark:border-gray-800 p-3 space-y-1 text-sm">
            <p class="text-xs font-semibold uppercase tracking-wide text-gray-400">Title</p>
            <p class="bg-red-50 dark:bg-red-950/40 text-red-700 dark:text-red-300 px-2 py-0.5 rounded">− {{ detail.title }} <span class="text-[11px] opacity-70">(this revision)</span></p>
            <p class="bg-green-50 dark:bg-green-950/40 text-green-700 dark:text-green-300 px-2 py-0.5 rounded">+ {{ detail.current.title }} <span class="text-[11px] opacity-70">(current)</span></p>
          </div>

          <!-- Canvas block diff -->
          <div v-if="isCanvas" class="space-y-2">
            <p class="text-xs font-semibold uppercase tracking-wide text-gray-400">Canvas blocks (revision → current)</p>
            <div v-if="canvasDiff.length" class="space-y-1.5 text-sm">
              <div
                v-for="(b, idx) in canvasDiff"
                :key="idx"
                class="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg border text-xs"
                :class="{
                  'bg-green-50 dark:bg-green-950/30 border-green-200 dark:border-green-900 text-green-800 dark:text-green-200': b.type === 'added',
                  'bg-red-50 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-800 dark:text-red-200': b.type === 'removed',
                  'bg-amber-50 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-200': b.type === 'changed' || b.type === 'reordered',
                  'bg-gray-50 dark:bg-gray-900 border-gray-200 dark:border-gray-800 text-gray-500': b.type === 'same',
                }"
              >
                <span class="font-medium truncate">
                  {{ b.type === 'added' ? '+' : b.type === 'removed' ? '−' : b.type === 'reordered' ? '↕' : b.type === 'changed' ? '~' : '·' }}
                  {{ b.label }}
                </span>
                <span v-if="b.changedKeys?.length" class="text-[11px] opacity-80 shrink-0">
                  changed: {{ b.changedKeys.slice(0, 4).join(', ') }}{{ b.changedKeys.length > 4 ? '…' : '' }}
                </span>
                <span v-else-if="b.type !== 'same'" class="text-[11px] opacity-80 capitalize shrink-0">{{ b.type }}</span>
              </div>
            </div>
            <p v-else class="text-xs text-gray-400">No block differences.</p>
          </div>

          <!-- TipTap line diff -->
          <div v-else class="space-y-2">
            <p class="text-xs font-semibold uppercase tracking-wide text-gray-400">Content (revision → current)</p>
            <div v-if="lineDiff.some(l => l.type !== 'same')" class="rounded-lg border border-gray-200 dark:border-gray-800 divide-y divide-gray-100 dark:divide-gray-800/60 text-xs font-mono">
              <div
                v-for="(line, idx) in lineDiff"
                :key="idx"
                class="px-3 py-1 whitespace-pre-wrap break-words"
                :class="{
                  'bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-200': line.type === 'removed',
                  'bg-green-50 dark:bg-green-950/40 text-green-800 dark:text-green-200': line.type === 'added',
                  'text-gray-600 dark:text-gray-400': line.type === 'same',
                }"
              >
                <span class="select-none opacity-60 mr-2">{{ line.type === 'removed' ? '−' : line.type === 'added' ? '+' : ' ' }}</span>{{ line.text }}
              </div>
            </div>
            <p v-else class="text-xs text-gray-400">Body text matches the current version.</p>
          </div>

          <!-- Metadata, SEO, fields & tags diff -->
          <div v-if="metaDiff.length" class="space-y-2">
            <p class="text-xs font-semibold uppercase tracking-wide text-gray-400">SEO, settings, fields &amp; tags</p>
            <div class="rounded-lg border border-gray-200 dark:border-gray-800 divide-y divide-gray-100 dark:divide-gray-800 text-xs">
              <div v-for="m in metaDiff" :key="m.field" class="p-2.5 space-y-1">
                <p class="font-medium text-gray-700 dark:text-gray-300">{{ m.label }}</p>
                <p class="text-red-700 dark:text-red-300">− {{ m.before }}</p>
                <p class="text-green-700 dark:text-green-300">+ {{ m.after }}</p>
              </div>
            </div>
          </div>
          <p v-else-if="detail.hasSnapshot" class="text-xs text-gray-400">SEO, settings, custom fields, and tags match the current version.</p>
        </div>

        <!-- Preview view -->
        <div v-else class="max-h-[60vh] overflow-y-auto pr-1 space-y-4">
          <div v-if="isCanvas" class="space-y-2">
            <p class="text-xs text-gray-500">{{ previewCanvasBlocks.length }} Canvas block{{ previewCanvasBlocks.length === 1 ? '' : 's' }} in this revision:</p>
            <ul class="space-y-1 text-sm">
              <li v-for="(b, idx) in previewCanvasBlocks" :key="idx" class="px-3 py-1.5 rounded bg-gray-50 dark:bg-gray-800/60 text-gray-700 dark:text-gray-200">
                {{ String(b.type ?? 'block').replace(/^canvas-/, '') }}
              </li>
            </ul>
          </div>
          <!-- eslint-disable-next-line vue/no-v-html -- renderTipTap() escapes text and allows only safe URLs -->
          <div v-else class="prose prose-sm dark:prose-invert max-w-none" v-html="previewHtml" />
        </div>

        <!-- Restore bar -->
        <div v-if="can('editor')" class="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-gray-200 dark:border-gray-800">
          <div v-if="detail.hasSnapshot" class="flex items-center gap-3 text-xs">
            <label class="flex items-center gap-1.5 cursor-pointer">
              <input v-model="restoreScope" type="radio" value="full" class="accent-primary-600">
              <span>Full version (with SEO, fields &amp; tags)</span>
            </label>
            <label class="flex items-center gap-1.5 cursor-pointer">
              <input v-model="restoreScope" type="radio" value="content" class="accent-primary-600">
              <span>Title &amp; body only</span>
            </label>
          </div>
          <span v-else class="text-xs text-gray-400">Older revision (title &amp; body only)</span>
          <div class="flex items-center gap-2 ml-auto">
            <UButton variant="ghost" color="neutral" size="sm" @click="showModal = false">Close</UButton>
            <UButton
              size="sm"
              icon="i-lucide-rotate-ccw"
              :loading="isRunning(detail.id)"
              @click="restore(detail.id, restoreScope)"
            >
              Restore this version
            </UButton>
          </div>
        </div>
      </div>
    </template>
  </UModal>
</template>

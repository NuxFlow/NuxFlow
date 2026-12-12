<script setup lang="ts">
import type { GeneratedPage } from '~/types/admin-forms'
import type { GenerationJob, GenerationJobSummary, GenerationPlanDraft } from '#shared/lib/ai-generation-types'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Generate with AI' })

const MAX_PLAN_PAGES = 10
const MAX_PROMPT = 2000

const { run, isRunning, toast } = useAdminAction()
const { confirm } = useConfirm()
const aiStatus = useAiStatus()

const prompt = ref('')
const genType = ref<'page' | 'site'>('site')
const tone = ref('professional')
const job = ref<GenerationJob | null>(null)
const starting = computed(() => isRunning('start'))
const approving = computed(() => isRunning('approve'))
const planDraft = ref<GenerationPlanDraft[]>([])
const driveError = ref('')
const bulkBusy = ref(false)

const typeOptions = [
  { value: 'site', label: 'Full site (multiple pages)' },
  { value: 'page', label: 'Single page' },
]
const toneOptions = ['professional', 'casual', 'friendly', 'bold', 'playful', 'technical'].map(t => ({ value: t, label: t[0]!.toUpperCase() + t.slice(1) }))

// ── History (and resuming an unfinished job) ────────────────────────────────
const { data: history, refresh: refreshHistory } = await useFetch<{ jobs: GenerationJobSummary[] }>('/api/v1/ai/generate', {
  default: () => ({ jobs: [] }),
})

function needsWork(j: GenerationJob): boolean {
  return (j.status === 'planning' && !j.plan?.length) || j.status === 'generating' || j.status === 'approved'
}

// ── Driving a job ───────────────────────────────────────────────────────────
// The server does one unit of work (the plan, or one page) per POST .../step while this
// page waits — see server/utils/site-generation.ts for why it isn't a background job.
// Leaving the page just pauses the job; it's resumable from the history list.
let driving = false
let unmounted = false
onBeforeUnmount(() => { unmounted = true })

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

async function drive() {
  if (driving || !job.value) return
  driving = true
  driveError.value = ''
  // Not useAdminAction(): a long loop of steps; a stop is shown on the page with a Continue button.
  try {
    while (!unmounted && job.value && needsWork(job.value)) {
      const url: string = `/api/v1/ai/generate/${job.value.id}/step`
      const next = await $fetch<GenerationJob>(url, { method: 'POST' })
      job.value = next
      // Another tab holds the job's lease — wait and check again rather than duplicating its work.
      if (next.busy) await sleep(3000)
    }
  }
  catch (e: unknown) {
    driveError.value = getErrorMessage(e, 'Generation stopped unexpectedly')
  }
  finally {
    driving = false
    void refreshHistory()
  }
}

watch(() => job.value?.plan, (plan) => {
  if (job.value?.status === 'planning' && plan?.length) {
    planDraft.value = plan.map(p => ({ title: p.title, slug: p.slug, description: p.description }))
  }
}, { immediate: true })

// A failed job can't be resumed (its plan or page never came back), so "Try again"
// starts a fresh one with the same request.
async function tryAgain(from: { prompt: string; type: 'page' | 'site'; tone: string | null }) {
  job.value = null
  driveError.value = ''
  prompt.value = from.prompt
  genType.value = from.type
  tone.value = from.tone ?? 'professional'
  await generate()
}

async function generate() {
  if (prompt.value.trim().length < 10) {
    toast.add({ title: 'Describe what you want in a bit more detail', color: 'warning' })
    return
  }
  const res = await run(() => $fetch<{ jobId: string; job: GenerationJob }>('/api/v1/ai/generate', {
    method: 'POST',
    body: { prompt: prompt.value.trim(), type: genType.value, tone: tone.value },
  }), { errorTitle: "Couldn't start generation", key: 'start' })
  if (!res) return
  job.value = res.job
  void drive()
}

async function openJob(id: string) {
  const url: string = `/api/v1/ai/generate/${id}`
  const opened = await run(() => $fetch<GenerationJob>(url), { errorTitle: "Couldn't open that generation" })
  if (!opened) return
  job.value = opened
  prompt.value = opened.prompt
  genType.value = opened.type
  tone.value = opened.tone ?? 'professional'
  void drive()
}

async function reloadJob() {
  if (!job.value) return
  const url: string = `/api/v1/ai/generate/${job.value.id}`
  job.value = await $fetch<GenerationJob>(url)
}

async function approve() {
  if (!job.value) return
  const pages = planDraft.value.map(p => ({ title: p.title.trim(), slug: p.slug.trim(), description: p.description.trim() }))
  if (pages.some(p => !p.title || !p.description)) {
    toast.add({ title: 'Every page needs a title and a description', color: 'warning' })
    return
  }
  const url: string = `/api/v1/ai/generate/${job.value.id}/approve`
  const approved = await run(() => $fetch<GenerationJob>(url, { method: 'POST', body: { pages } }), { errorTitle: "Couldn't approve plan", key: 'approve' })
  if (!approved) return
  job.value = approved
  void drive()
}

function startOver() {
  job.value = null
  prompt.value = ''
  driveError.value = ''
}

// ── Review ──────────────────────────────────────────────────────────────────
const reviewPages = computed<GeneratedPage[]>(() => {
  const j = job.value
  if (!j?.plan) return []
  const items = new Map(j.items.map(i => [i.id, i]))
  return j.plan.map((p, index) => {
    const found = p.contentItemId ? items.get(p.contentItemId) : undefined
    // A discarded page is in the Trash: shown as discarded, with no Edit/Publish on it
    // (QA GAP-005 — the card kept offering them for the trashed page).
    const item = found?.status === 'trashed' ? undefined : found
    return {
      index,
      title: p.title || 'Generated page',
      slug: p.slug,
      error: p.error,
      item,
      missing: Boolean(p.contentItemId && !item),
      homepageCandidate: j.type === 'page' || p.slug === 'home',
    }
  })
})
const draftItems = computed(() => reviewPages.value.flatMap(p => (p.item?.status === 'draft' ? [p.item] : [])))
// The header's verdict: a run where pages failed isn't a green "Generated 0 pages".
const madeCount = computed(() => reviewPages.value.filter(p => p.item || p.missing).length)
const failedCount = computed(() => reviewPages.value.filter(p => p.error && !p.item && !p.missing).length)

async function regenerate(index: number) {
  if (!job.value) return
  // A page that's already made is replaced, including any edits made to the draft since.
  const made = job.value.plan?.[index]
  if (made?.contentItemId) {
    const ok = await confirm({
      title: `Regenerate "${made.title}"?`,
      description: 'The AI writes this page again and replaces the draft, including any changes you made to it since.',
      confirmLabel: 'Regenerate',
    })
    if (!ok) return
  }
  const url: string = `/api/v1/ai/generate/${job.value.id}/regenerate`
  const next = await run(() => $fetch<GenerationJob>(url, { method: 'POST', body: { index } }), { errorTitle: "Couldn't regenerate page", key: `page:${index}` })
  if (next) job.value = next
}

async function openPreview(page: GeneratedPage) {
  if (!page.item) return
  // Opened synchronously (before the await) so popup blockers treat it as user-initiated.
  const win = window.open('about:blank', '_blank')
  const url: string = `/api/v1/content/${page.item.id}/preview-link`
  const res = await run(() => $fetch<{ url: string }>(url, { method: 'POST' }), { errorTitle: "Couldn't open a preview" })
  if (!res) win?.close()
  else if (win) win.location.href = res.url
  else window.open(res.url, '_blank')
}

async function discard(page: GeneratedPage) {
  if (!page.item) return
  const ok = await confirm({ title: `Discard "${page.item.title}"?`, description: 'The draft page moves to the Trash, where you can restore it for 30 days.', confirmLabel: 'Discard', color: 'error' })
  if (!ok) return
  const url: string = `/api/v1/content/${page.item.id}`
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'DELETE' })
    await reloadJob()
  }, { errorTitle: "Couldn't discard the page", key: `page:${page.index}` })
}

async function makeHomepage(page: GeneratedPage) {
  if (!page.item) return
  const ok = await confirm({
    title: `Publish "${page.item.title}" as your homepage?`,
    description: 'It goes live at your site’s main address straight away. Your current homepage is kept as a draft at /previous-home, so nothing is lost.',
    confirmLabel: 'Publish as homepage',
    color: 'primary',
  })
  if (!ok) return
  const url: string = `/api/v1/content/${page.item.id}/make-homepage`
  await run(async () => {
    await $fetch<Record<string, unknown>>(url, { method: 'POST' })
    await reloadJob()
  }, { successTitle: 'Homepage published', errorTitle: "Couldn't make this the homepage", key: `page:${page.index}` })
}

async function forEachDraft(action: 'publish' | 'discard') {
  const drafts = draftItems.value
  if (!drafts.length) return
  // A whole site's planned home page replaces the current homepage — published as a plain
  // page it would only go live at /home-2, with the old homepage still at /.
  const newHome = job.value?.type === 'site'
    ? reviewPages.value.find(p => p.slug === 'home' && p.item?.status === 'draft' && p.item.slug !== 'home')?.item
    : undefined
  const ok = await confirm(action === 'publish'
    ? {
        title: `Publish ${drafts.length} page${drafts.length === 1 ? '' : 's'}?`,
        description: newHome
          ? `They go live on the site straight away, and "${newHome.title}" becomes your homepage. Your current homepage is kept as a draft at /previous-home, so nothing is lost.`
          : 'They go live on the site straight away.',
        confirmLabel: 'Publish',
        color: 'primary',
      }
    : { title: `Discard ${drafts.length} draft page${drafts.length === 1 ? '' : 's'}?`, description: 'The draft pages are deleted.', confirmLabel: 'Discard all', color: 'error' })
  if (!ok) return
  bulkBusy.value = true
  let failed = 0
  for (const item of drafts) {
    const url: string = `/api/v1/content/${item.id}`
    const homepageUrl: string = `/api/v1/content/${item.id}/make-homepage`
    try {
      if (action === 'publish' && item.id === newHome?.id) await $fetch<Record<string, unknown>>(homepageUrl, { method: 'POST' })
      else if (action === 'publish') await $fetch<Record<string, unknown>>(url, { method: 'PATCH', body: { status: 'published' } })
      else await $fetch<Record<string, unknown>>(url, { method: 'DELETE' })
    }
    catch {
      failed++
    }
  }
  bulkBusy.value = false
  await reloadJob()
  const done = drafts.length - failed
  toast.add({
    title: action === 'publish' ? `Published ${done} page${done === 1 ? '' : 's'}` : `Discarded ${done} page${done === 1 ? '' : 's'}`,
    description: failed ? `${failed} couldn't be ${action === 'publish' ? 'published' : 'discarded'} — try those from the content list.` : undefined,
    color: failed ? 'warning' : 'success',
  })
}

const currentPageIndex = computed(() => job.value?.plan?.findIndex(p => !p.contentItemId && !p.error) ?? -1)
const progressPercent = computed(() => {
  if (!job.value?.totalCount) return 0
  return Math.round((job.value.generatedCount / job.value.totalCount) * 100)
})

function appendDictation(text: string) {
  prompt.value = (prompt.value ? `${prompt.value.trimEnd()} ${text}` : text).slice(0, MAX_PROMPT)
}

const statusLabel: Record<GenerationJob['status'], string> = {
  planning: 'Awaiting plan approval',
  approved: 'In progress',
  generating: 'In progress',
  complete: 'Complete',
  failed: 'Failed',
}
</script>

<template>
  <AdminPage
    description="Describe a page or a whole small site. AI plans it, builds it from your site's blocks, and saves every page as a draft for you to preview, regenerate, and publish."
    width="default"
  >
    <template #title>
      <div class="flex flex-wrap items-center gap-2.5">
        <h1 class="text-xl font-semibold tracking-tight text-highlighted flex items-center gap-2">
          <UIcon name="i-lucide-sparkles" class="text-primary" />
          Generate with AI
        </h1>
        <UBadge
          v-if="aiStatus.available.value"
          color="success"
          variant="subtle"
          size="xs"
          icon="i-lucide-check-circle"
        >
          {{ aiStatus.providerLabel.value ? `${aiStatus.providerLabel.value} ready` : 'AI ready' }}
        </UBadge>
        <UBadge
          v-else
          color="warning"
          variant="subtle"
          size="xs"
          icon="i-lucide-alert-circle"
        >
          AI unavailable
        </UBadge>
      </div>
    </template>

    <UAlert
      v-if="!aiStatus.available.value && aiStatus.message.value"
      color="warning"
      variant="soft"
      icon="i-lucide-alert-triangle"
      :description="aiStatus.message.value"
    />

    <UCard>
      <div class="space-y-4">
        <UFormField label="What do you want?" :hint="`${prompt.length}/${MAX_PROMPT}`">
          <template #help>
            <span class="flex items-center justify-between gap-2">
              The more specific the better: business name, audience, sections you want, and the style.
              <AiVoiceInput v-if="!job" @transcribed="appendDictation" />
            </span>
          </template>
          <!-- UTextarea's root is inline-flex, so without w-full it shrinks to its content
               width instead of filling the card. -->
          <UTextarea
            v-model="prompt"
            class="w-full"
            :rows="6"
            autoresize
            :maxrows="16"
            :maxlength="MAX_PROMPT"
            placeholder="e.g. A site for Flux, a project-management SaaS for small design agencies — home page with hero, three-column features, testimonials and FAQ; a pricing page with three plans; an about page; and a contact page."
            :disabled="starting || !!job"
          />
        </UFormField>

        <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <UFormField label="Scope">
            <URadioGroup v-model="genType" :items="typeOptions" :disabled="starting || !!job" />
          </UFormField>
          <UFormField label="Tone">
            <USelect v-model="tone" :items="toneOptions" class="w-full" :disabled="starting || !!job" />
          </UFormField>
        </div>
      </div>

      <template #footer>
        <UButton v-if="!job" :loading="starting" :disabled="!aiStatus.available.value" icon="i-lucide-sparkles" @click="generate">
          Generate
        </UButton>
        <UButton v-else variant="outline" icon="i-lucide-rotate-ccw" @click="startOver">
          Start something new
        </UButton>
      </template>
    </UCard>

    <!-- Plan review (site jobs only) -->
    <UCard v-if="job && job.status === 'planning' && job.plan?.length">
      <template #header>
        <p class="text-sm font-semibold">Proposed pages</p>
        <p class="text-xs text-gray-500 mt-0.5">Edit, reorder, remove, or add pages — each description is what the AI designs that page from.</p>
      </template>
      <AdminAiPlanEditor v-model="planDraft" :max="MAX_PLAN_PAGES" :disabled="approving" />
      <template #footer>
        <UButton :loading="approving" icon="i-lucide-check" @click="approve">
          Generate {{ planDraft.length }} page{{ planDraft.length === 1 ? '' : 's' }}
        </UButton>
      </template>
    </UCard>

    <!-- Planning -->
    <UCard v-else-if="job && job.status === 'planning'">
      <div class="flex items-center gap-3 text-sm text-gray-500">
        <UIcon name="i-lucide-loader-2" class="animate-spin" />
        Planning your site…
      </div>
    </UCard>

    <!-- Generating -->
    <UCard v-else-if="job && (job.status === 'generating' || job.status === 'approved')">
      <div class="space-y-3">
        <div class="flex items-center gap-3 text-sm text-gray-500">
          <UIcon name="i-lucide-loader-2" class="animate-spin" />
          <span v-if="job.totalCount > 1">Generating page {{ Math.min(job.generatedCount + 1, job.totalCount) }} of {{ job.totalCount }}… keep this page open.</span>
          <span v-else>Generating your page… keep this page open.</span>
        </div>
        <div v-if="job.totalCount > 1" class="h-1.5 rounded-full bg-gray-100 dark:bg-gray-800 overflow-hidden">
          <div class="h-full bg-primary-400 rounded-full transition-all" :style="{ width: `${progressPercent}%` }" />
        </div>
        <ul v-if="job.type === 'site' && job.plan" class="space-y-1 text-sm">
          <li v-for="(p, i) in job.plan" :key="i" class="flex items-center gap-2">
            <UIcon
              :name="p.contentItemId ? 'i-lucide-check' : p.error ? 'i-lucide-x' : i === currentPageIndex ? 'i-lucide-loader-2' : 'i-lucide-circle'"
              :class="[p.contentItemId ? 'text-green-500' : p.error ? 'text-red-500' : 'text-gray-400', { 'animate-spin': !p.contentItemId && !p.error && i === currentPageIndex }]"
            />
            {{ p.title }}
          </li>
        </ul>
      </div>
    </UCard>

    <UAlert
      v-if="driveError && job && needsWork(job)"
      color="warning"
      variant="soft"
      icon="i-lucide-pause-circle"
      title="Generation paused"
      :description="driveError"
      :actions="[{ label: 'Resume', icon: 'i-lucide-play', onClick: () => { void drive() } }]"
    />

    <!-- Review -->
    <UCard v-if="job && job.status === 'complete'">
      <template #header>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p v-if="madeCount === 0" class="text-sm font-semibold text-red-600 dark:text-red-400 flex items-center gap-1.5" data-testid="generate-verdict">
              <UIcon name="i-lucide-x-circle" /> No pages were generated
            </p>
            <p v-else-if="failedCount" class="text-sm font-semibold text-amber-600 dark:text-amber-400 flex items-center gap-1.5" data-testid="generate-verdict">
              <UIcon name="i-lucide-alert-triangle" /> Generated {{ madeCount }} of {{ madeCount + failedCount }} pages
            </p>
            <p v-else class="text-sm font-semibold text-green-600 dark:text-green-400 flex items-center gap-1.5" data-testid="generate-verdict">
              <UIcon name="i-lucide-check-circle" /> Generated {{ madeCount }} page{{ madeCount === 1 ? '' : 's' }}
            </p>
            <p class="text-xs text-gray-500 mt-0.5">{{ failedCount ? 'Press Retry on a page that failed. ' : '' }}Nothing is live yet — preview each draft, regenerate any you don't like, then publish.</p>
          </div>
          <div v-if="draftItems.length" class="flex items-center gap-2">
            <UButton size="sm" variant="outline" color="error" icon="i-lucide-trash-2" :disabled="bulkBusy" @click="forEachDraft('discard')">Discard all</UButton>
            <UButton size="sm" icon="i-lucide-globe" :loading="bulkBusy" @click="forEachDraft('publish')">Publish all</UButton>
          </div>
        </div>
      </template>
      <div class="space-y-3">
        <AdminAiGeneratedPageCard
          v-for="page in reviewPages"
          :key="page.index"
          :page="page"
          :busy="isRunning(`page:${page.index}`) || bulkBusy"
          @regenerate="regenerate(page.index)"
          @discard="discard(page)"
          @preview="openPreview(page)"
          @make-homepage="makeHomepage(page)"
        />
      </div>
    </UCard>

    <UAlert
      v-else-if="job && job.status === 'failed'"
      color="error"
      variant="soft"
      icon="i-lucide-x-circle"
      title="Generation failed"
      :description="job.error ?? 'Unknown error'"
      :actions="[{ label: 'Try again', icon: 'i-lucide-rotate-cw', onClick: () => { void tryAgain(job!) } }]"
    />

    <!-- History -->
    <UCard v-if="!job && history.jobs.length">
      <template #header>
        <p class="text-sm font-semibold">Recent generations</p>
      </template>
      <ul class="divide-y divide-gray-100 dark:divide-gray-800">
        <li v-for="h in history.jobs.slice(0, 10)" :key="h.id" class="py-2.5 flex items-center gap-3">
          <div class="flex-1 min-w-0">
            <p class="text-sm truncate">{{ h.prompt }}</p>
            <p class="text-xs text-gray-400">
              {{ h.type === 'site' ? 'Site' : 'Page' }} · {{ statusLabel[h.status] }}<template v-if="h.totalCount"> · {{ h.generatedCount }}/{{ h.totalCount }} pages</template>
              · {{ formatLocalDateTime(h.createdAt) }}
            </p>
          </div>
          <UButton
            v-if="h.status !== 'failed'"
            size="xs"
            variant="outline"
            :icon="h.status === 'complete' ? 'i-lucide-eye' : 'i-lucide-play'"
            @click="openJob(h.id)"
          >
            {{ h.status === 'complete' ? 'Review' : h.status === 'planning' ? 'Continue' : 'Resume' }}
          </UButton>
          <UButton v-else size="xs" variant="outline" icon="i-lucide-rotate-cw" :loading="starting" @click="tryAgain(h)">
            Try again
          </UButton>
        </li>
      </ul>
    </UCard>
  </AdminPage>
</template>

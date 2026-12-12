<script setup lang="ts">
import type { AdminComment } from '#shared/lib/comment-types'
definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Comments' })

const statusTab = ref<'pending' | 'approved' | 'spam' | 'trash'>('pending')
const tabs = [
  { label: 'Pending', value: 'pending', color: 'warning' },
  { label: 'Approved', value: 'approved', color: 'success' },
  { label: 'Spam', value: 'spam', color: 'error' },
  { label: 'Trash', value: 'trash', color: 'neutral' },
]

const search = ref('')
const searchTerm = ref('')
let searchTimer: ReturnType<typeof setTimeout> | undefined
watch(search, (v) => {
  clearTimeout(searchTimer)
  searchTimer = setTimeout(() => { searchTerm.value = v.trim() }, 300)
})
const page = ref(1)
watch([statusTab, searchTerm], () => { page.value = 1 })

interface CommentsResponse { comments: AdminComment[]; total: number; page: number; limit: number; counts: Partial<Record<AdminComment['status'], number>> }
const { data, refresh, pending } = await useFetch<CommentsResponse>('/api/v1/comments', {
  query: computed(() => ({ status: statusTab.value, page: String(page.value), ...(searchTerm.value ? { q: searchTerm.value } : {}) })),
  watch: [statusTab, searchTerm, page],
  default: () => ({ comments: [], total: 0, page: 1, limit: 50, counts: {} }),
})
const pageCount = computed(() => Math.max(1, Math.ceil((data.value.total || 0) / (data.value.limit || 50))))

const { run, isRunning, loading: anyBusy } = useAdminAction()
const { confirm } = useConfirm()
const { can } = useSiteRole()
const canManageSettings = computed(() => can('admin'))

// Site-wide comment settings (saved via PATCH /api/v1/settings, admin-only).
const commentsEnabled = ref(true)
const autoCloseDays = ref(0)
const settingsLoaded = ref(false)

async function loadCommentSettings() {
  if (!canManageSettings.value || settingsLoaded.value) return
  try {
    const res = await $fetch<{ settings?: Record<string, unknown> }>('/api/v1/settings')
    const s = res.settings ?? {}
    commentsEnabled.value = s['comments.enabled'] !== false && s['comments.enabled'] !== 'false'
    const rawDays = Number(s['comments.auto_close_days'] ?? 0)
    autoCloseDays.value = Number.isFinite(rawDays) && rawDays > 0 ? Math.floor(rawDays) : 0
    settingsLoaded.value = true
  } catch {
    // Non-admin or transient error — keep moderation list working
  }
}

// The role may still be loading on a direct visit: load the settings once it's known.
onMounted(() => watch(canManageSettings, () => { void loadCommentSettings() }, { immediate: true }))

async function saveCommentSettings() {
  const days = Math.max(0, Math.min(3650, Math.floor(Number(autoCloseDays.value) || 0)))
  autoCloseDays.value = days
  await run(() => $fetch<unknown>('/api/v1/settings', {
    method: 'PATCH',
    body: {
      settings: {
        'comments.enabled': commentsEnabled.value,
        'comments.auto_close_days': days,
      },
    },
  }), { key: 'settings', successTitle: 'Comment settings saved', errorTitle: "Couldn't save comment settings" })
}

const replyingToId = ref<string | null>(null)
const replyBody = ref('')

function openReply(id: string) {
  replyingToId.value = replyingToId.value === id ? null : id
  replyBody.value = ''
}

async function submitReply(id: string) {
  const text = replyBody.value.trim()
  if (!text) return
  await run(async () => {
    await $fetch<Record<string, unknown>>(`/api/v1/comments/${id}/reply`, {
      method: 'POST',
      body: { body: text },
    })
    replyingToId.value = null
    replyBody.value = ''
    await refresh()
  }, { successTitle: 'Reply posted', errorTitle: "Couldn't post reply", key: `reply:${id}` })
}

async function setStatus(id: string, status: AdminComment['status']) {
  await run(async () => {
    await $fetch<Record<string, unknown>>(`/api/v1/comments/${id}`, { method: 'PATCH', body: { status } })
    await refresh()
  }, { errorTitle: "Couldn't update comment status", key: id })
}

async function deleteComment(id: string) {
  const ok = await confirm({
    title: 'Permanently delete this comment?',
    description: 'This cannot be undone. To just hide it instead, use Trash.',
    confirmLabel: 'Delete',
  })
  if (!ok) return
  await run(async () => {
    await $fetch<Record<string, unknown>>(`/api/v1/comments/${id}`, { method: 'DELETE' })
    await refresh()
  }, { errorTitle: "Couldn't delete comment", key: id })
}

function authorLabel(c: AdminComment) {
  return c.authorName ?? c.guestName ?? 'Anonymous'
}
function authorEmail(c: AdminComment) {
  return c.authorEmail ?? c.guestEmail ?? ''
}

type UColor = 'warning' | 'success' | 'error' | 'neutral' | 'info'
const statusColors: Record<string, UColor> = {
  pending: 'warning',
  approved: 'success',
  spam: 'error',
  trash: 'neutral',
}
</script>

<template>
  <AdminPage
    title="Comments"
    description="Review and moderate reader comments."
    width="default"
  >

    <!-- Site-wide comment settings (admins only) -->
    <UCard v-if="canManageSettings && settingsLoaded">
      <div class="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div class="space-y-4 flex-1">
          <div class="flex items-start justify-between gap-4">
            <div>
              <p class="text-sm font-medium text-gray-900 dark:text-white">Allow comments on this site</p>
              <p class="text-xs text-gray-400 mt-0.5">Switch off to disable comments across every page and post at once.</p>
            </div>
            <USwitch v-model="commentsEnabled" aria-label="Allow comments on this site" />
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <UFormField label="Automatically close comments after (days)" hint="0 keeps comments open indefinitely. Existing comments stay visible.">
              <UInput
                v-model.number="autoCloseDays"
                type="number"
                min="0"
                max="3650"
                step="1"
                class="w-32"
                :disabled="!commentsEnabled"
              />
            </UFormField>
          </div>
        </div>
        <UButton size="sm" :loading="isRunning('settings')" @click="saveCommentSettings">Save settings</UButton>
      </div>
    </UCard>

    <!-- Status tabs -->
    <div class="flex gap-1 p-1 bg-gray-100 dark:bg-gray-800 rounded-xl w-fit">
      <button
        v-for="tab in tabs"
        :key="tab.value"
        class="px-4 py-1.5 rounded-lg text-sm font-medium transition-colors"
        :class="statusTab === tab.value
          ? 'bg-white dark:bg-gray-900 shadow-sm text-gray-900 dark:text-white'
          : 'text-gray-500 hover:text-gray-700 dark:hover:text-gray-300'"
        @click="statusTab = tab.value as AdminComment['status']"
      >
        {{ tab.label }}
        <span v-if="data.counts[tab.value as AdminComment['status']]" class="ml-1 text-xs opacity-60">{{ data.counts[tab.value as AdminComment['status']] }}</span>
      </button>
    </div>

    <UInput v-model="search" icon="i-lucide-search" placeholder="Find by text or name…" size="sm" class="w-64" aria-label="Find comments" />

    <!-- Loading -->
    <div v-if="pending" class="flex justify-center py-12">
      <UIcon name="i-lucide-loader-2" class="w-6 h-6 animate-spin text-gray-400" />
    </div>

    <!-- Empty state -->
    <div v-else-if="data.comments.length === 0" class="text-center py-16 text-gray-400">
      <UIcon name="i-lucide-message-circle" class="w-12 h-12 mx-auto mb-3 opacity-30" />
      <p class="text-sm">{{ searchTerm ? 'Nothing matches' : `No ${statusTab} comments` }}</p>
    </div>

    <!-- Comment list -->
    <div v-else class="space-y-3">
      <UCard v-for="comment in data.comments" :key="comment.id">
        <div class="space-y-3">
          <!-- Meta row -->
          <div class="flex items-start justify-between gap-4">
            <div class="flex items-center gap-3 min-w-0">
              <div class="w-8 h-8 rounded-full bg-gray-200 dark:bg-gray-700 flex items-center justify-center shrink-0 text-xs font-medium uppercase">
                {{ authorLabel(comment).charAt(0) }}
              </div>
              <div class="min-w-0">
                <p class="text-sm font-medium truncate">{{ authorLabel(comment) }}</p>
                <p class="text-xs text-gray-400 truncate">{{ authorEmail(comment) }}</p>
                <p v-if="comment.parentId" class="text-xs text-gray-500 truncate">
                  <UIcon name="i-lucide-corner-down-right" class="inline w-3 h-3" /> In reply to {{ comment.parentAuthorName || 'a comment' }}
                </p>
              </div>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <UBadge :color="statusColors[comment.status]" :label="comment.status" variant="soft" size="xs" />
              <span class="text-xs text-gray-400">{{ formatLocalDate(comment.createdAt) }}</span>
            </div>
          </div>

          <!-- Content -->
          <p class="text-sm text-gray-700 dark:text-gray-300 leading-relaxed">{{ comment.body }}</p>

          <!-- On post -->
          <p v-if="comment.itemTitle" class="text-xs text-gray-400">
            On: <NuxtLink :to="`/admin/content/${comment.itemId}`" class="text-primary-500 hover:underline">{{ comment.itemTitle }}</NuxtLink>
          </p>

          <!-- Actions -->
          <div class="flex flex-wrap items-center gap-2 pt-1">
            <template v-if="comment.status !== 'spam' && comment.status !== 'trash'">
              <UButton size="xs" color="primary" variant="soft" icon="i-lucide-reply" :disabled="anyBusy && !isRunning(`reply:${comment.id}`)" @click="openReply(comment.id)">
                Reply
              </UButton>
            </template>
            <template v-if="comment.status !== 'approved'">
              <UButton size="xs" color="success" variant="soft" icon="i-lucide-check" :loading="isRunning(comment.id)" :disabled="anyBusy && !isRunning(comment.id)" @click="setStatus(comment.id, 'approved')">
                Approve
              </UButton>
            </template>
            <template v-if="comment.status !== 'pending'">
              <UButton size="xs" variant="soft" icon="i-lucide-clock" :loading="isRunning(comment.id)" :disabled="anyBusy && !isRunning(comment.id)" @click="setStatus(comment.id, 'pending')">
                Pending
              </UButton>
            </template>
            <template v-if="comment.status !== 'spam'">
              <UButton size="xs" color="warning" variant="soft" icon="i-lucide-shield-x" :loading="isRunning(comment.id)" :disabled="anyBusy && !isRunning(comment.id)" @click="setStatus(comment.id, 'spam')">
                Spam
              </UButton>
            </template>
            <template v-if="comment.status !== 'trash'">
              <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-trash-2" :loading="isRunning(comment.id)" :disabled="anyBusy && !isRunning(comment.id)" @click="setStatus(comment.id, 'trash')">
                Trash
              </UButton>
            </template>
            <UButton size="xs" color="error" variant="ghost" icon="i-lucide-x" :loading="isRunning(comment.id)" :disabled="anyBusy && !isRunning(comment.id)" @click="deleteComment(comment.id)">
              Delete
            </UButton>
          </div>

          <!-- Inline reply form -->
          <div v-if="replyingToId === comment.id" class="pt-2 border-t border-default space-y-2">
            <UTextarea
              v-model="replyBody"
              autofocus
              placeholder="Write a reply…"
              :rows="3"
              autoresize
              class="w-full"
              :disabled="isRunning(`reply:${comment.id}`)"
            />
            <div class="flex items-center gap-2">
              <UButton
                size="xs"
                color="primary"
                icon="i-lucide-send"
                :loading="isRunning(`reply:${comment.id}`)"
                :disabled="!replyBody.trim()"
                @click="submitReply(comment.id)"
              >
                Send reply
              </UButton>
              <UButton size="xs" variant="ghost" color="neutral" :disabled="isRunning(`reply:${comment.id}`)" @click="replyingToId = null">
                Cancel
              </UButton>
            </div>
          </div>
        </div>
      </UCard>
    </div>

    <div v-if="pageCount > 1" class="flex items-center justify-center gap-3 text-sm">
      <UButton size="xs" variant="outline" color="neutral" icon="i-lucide-chevron-left" :disabled="page <= 1" aria-label="Previous page" @click="page--" />
      <span class="text-gray-500">Page {{ page }} of {{ pageCount }} · {{ data.total }} comments</span>
      <UButton size="xs" variant="outline" color="neutral" icon="i-lucide-chevron-right" :disabled="page >= pageCount" aria-label="Next page" @click="page++" />
    </div>
  </AdminPage>
</template>

<script setup lang="ts">
import type { MediaFolder } from '#shared/lib/media-types'
// Presentational folder list + create/delete UI extracted from media/index.vue —
// the parent still owns all folder state and the actual fetch calls (create/delete/
// select), this component just renders the list and bubbles user intent up via emits.

const props = defineProps<{
  folders: MediaFolder[]
  unfolderedCount: number
  totalFilesCount: number
  selectedFolderId: string | null | undefined
  creatingFolder: boolean
  newFolderName: string
  /** Creating and deleting folders is editor+ (server: folders/*). */
  canManage?: boolean
}>()

const emit = defineEmits<{
  select: [id: string | null | undefined]
  'update:newFolderName': [name: string]
  'start-create': []
  'submit-create': []
  'cancel-create': []
  delete: [id: string]
  edit: [id: string]
  'drop-files': [ids: string[], folderId: string | null]
}>()

// Folders inside folders are indented under them.
const rows = computed(() => folderTree(props.folders))

// Drag-and-drop: highlight a folder (or "Unorganised") when media items are dragged over it.
const DRAG_MIME = 'application/x-nuxflow-media-ids'
const dragOverTarget = ref<string | null | undefined>(undefined)

function isMediaDrag(e: DragEvent): boolean {
  return Boolean(props.canManage && e.dataTransfer?.types?.includes(DRAG_MIME))
}

function onFolderDragOver(e: DragEvent, target: string | null) {
  if (!isMediaDrag(e)) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'move'
  dragOverTarget.value = target
}

function onFolderDragLeave(target: string | null) {
  if (dragOverTarget.value === target) dragOverTarget.value = undefined
}

function onFolderDrop(e: DragEvent, target: string | null) {
  dragOverTarget.value = undefined
  if (!props.canManage) return
  const raw = e.dataTransfer?.getData(DRAG_MIME)
  if (!raw) return
  e.preventDefault()
  try {
    const ids = JSON.parse(raw)
    if (Array.isArray(ids) && ids.length > 0 && ids.every(id => typeof id === 'string')) {
      emit('drop-files', ids, target)
    }
  } catch { /* ignore malformed drag payload */ }
}

// UInput's exposed instance shape is enough here — only its root element is needed
// to reach the underlying native <input> for the manual focus() call below.
const newFolderInput = ref<{ $el?: HTMLElement } | null>(null)

// Called by the parent (via a template ref to this component) right after it flips
// `creatingFolder` to true, mirroring the original inline nextTick-focus behavior.
defineExpose({
  focusInput: () => newFolderInput.value?.$el?.querySelector('input')?.focus(),
})
</script>

<template>
  <aside class="w-full md:w-44 shrink-0 space-y-0.5">
    <button
      class="w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm font-medium transition-colors"
      :class="selectedFolderId === undefined ? 'bg-primary-50 dark:bg-primary-900/30 text-primary-600 dark:text-primary-400' : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800'"
      @click="emit('select', undefined)"
    >
      <span class="flex items-center gap-2">
        <UIcon name="i-lucide-images" class="w-4 h-4" />
        All files
      </span>
      <span class="text-xs opacity-60">{{ totalFilesCount }}</span>
    </button>

    <button
      class="w-full flex items-center justify-between px-3 py-2 rounded-lg text-sm transition-colors"
      :class="[
        selectedFolderId === null ? 'bg-primary-50 dark:bg-primary-900/30 text-primary-600 dark:text-primary-400' : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800',
        dragOverTarget === null ? 'ring-2 ring-primary-500 bg-primary-50/70 dark:bg-primary-900/40' : '',
      ]"
      @click="emit('select', null)"
      @dragover="onFolderDragOver($event, null)"
      @dragleave="onFolderDragLeave(null)"
      @drop="onFolderDrop($event, null)"
    >
      <span class="flex items-center gap-2">
        <UIcon name="i-lucide-inbox" class="w-4 h-4" />
        Unorganised
      </span>
      <span class="text-xs opacity-60">{{ unfolderedCount }}</span>
    </button>

    <USeparator class="my-2" />

    <div
      v-for="{ folder, depth } in rows"
      :key="folder.id"
      class="group w-full flex items-center justify-between py-2 pr-3 rounded-lg text-sm transition-colors cursor-pointer"
      :class="[
        selectedFolderId === folder.id ? 'bg-primary-50 dark:bg-primary-900/30 text-primary-600 dark:text-primary-400' : 'text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800',
        dragOverTarget === folder.id ? 'ring-2 ring-primary-500 bg-primary-50/70 dark:bg-primary-900/40' : '',
      ]"
      :style="{ paddingLeft: `${0.75 + depth * 0.75}rem` }"
      @click="emit('select', folder.id)"
      @dragover="onFolderDragOver($event, folder.id)"
      @dragleave="onFolderDragLeave(folder.id)"
      @drop="onFolderDrop($event, folder.id)"
    >
      <span class="flex items-center gap-2 truncate min-w-0">
        <UIcon name="i-lucide-folder" class="w-4 h-4 shrink-0" />
        <span class="truncate" :title="folder.name">{{ folder.name }}</span>
      </span>
      <span class="flex items-center gap-1 shrink-0">
        <span class="text-xs opacity-60">{{ folder.fileCount }}</span>
        <UButton
          v-if="canManage"
          icon="i-lucide-pencil"
          size="xs"
          variant="ghost"
          color="neutral"
          :aria-label="`Rename or move folder ${folder.name}`"
          class="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100"
          @click.stop="emit('edit', folder.id)"
        />
        <UButton
          v-if="canManage"
          icon="i-lucide-trash-2"
          size="xs"
          variant="ghost"
          color="error"
          :aria-label="`Delete folder ${folder.name}`"
          class="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 -mr-1"
          @click.stop="emit('delete', folder.id)"
        />
      </span>
    </div>

    <div v-if="creatingFolder && canManage" class="px-1 pt-1">
      <UInput
        ref="newFolderInput"
        :model-value="newFolderName"
        size="sm"
        placeholder="Folder name"
        autofocus
        @update:model-value="(v) => emit('update:newFolderName', String(v))"
        @keyup.enter="emit('submit-create')"
        @keyup.escape="emit('cancel-create')"
      />
      <div class="flex gap-1 mt-1">
        <UButton size="xs" @click="emit('submit-create')">Add</UButton>
        <UButton size="xs" variant="ghost" @click="emit('cancel-create')">Cancel</UButton>
      </div>
    </div>
    <button
      v-else-if="canManage"
      class="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
      @click="emit('start-create')"
    >
      <UIcon name="i-lucide-folder-plus" class="w-4 h-4" />
      {{ selectedFolderId ? 'New folder here' : 'New folder' }}
    </button>
  </aside>
</template>

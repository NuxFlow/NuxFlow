<script setup lang="ts">
// The media library. This page wires the pieces together; the work lives in useMediaLibrary
// (folders, listing, filters), useMediaUpload, useMediaBulkTools (sizes, alt text),
// useMediaFolders, useMediaDetail (the file panel) and useMediaSelection (bulk move/delete).
import { MEDIA_PAGE_SIZE } from '~/composables/useMediaLibrary'
import { MAX_UPLOAD_MB } from '~/composables/useMediaUpload'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Media' })

// Viewers browse; authors upload and describe files; editors also delete and organise
// (the server checks the same: media/upload, media/[id].delete, media/folders).
const { can } = useSiteRole()

// One instance for the whole page; each action has its own key for its spinner.
const action = useAdminAction()
const { isRunning, toast } = action

const library = useMediaLibrary()
const {
  selectedFolderId, folders, unfolderedCount, allFilesCount, folderOptions,
  mediaPage, viewMode, search, kind, sort,
  data, mediaError, files, totalFiles, pageRangeText, emptyText,
  refresh, refreshFolders, refreshMedia,
} = library
await library.ready

const { uploading, fileInput, uploadRows, uploadSummary, handleUpload, onDrop, chooseFiles } = useMediaUpload({ action, selectedFolderId, refresh })
const { bulkAltLoading, bulkVariantsLoading, bulkVariantsLabel, bulkAltLabel, runBulkImageVariants, runBulkAltText } = useMediaBulkTools({ action, files, refresh, refreshMedia })
const {
  creatingFolder, newFolderName, folderSidebar, createFolder, startCreatingFolder, cancelCreatingFolder,
  editingFolder, editParentOptions, startEditFolder, saveFolder, deleteFolder,
} = useMediaFolders({ action, folders, selectedFolderId, refresh, refreshFolders })
const {
  showDetail, detail, detailForm, detailLoading, savingDetail, deletingDetail, replacingDetail, detailAiLoading,
  openDetail, generateDetailAltText, saveDetail, replaceDetailFile, deleteFile,
} = useMediaDetail({ action, refresh })
const {
  selectedIds, toggleFile, clearSelection, bulkFolder, moveFilesToFolder, bulkMove, onMediaDragStart, bulkDelete,
} = useMediaSelection({ action, data, canManage: () => can('editor'), refresh })

const showAiImageModal = ref(false)
function onAiImageGenerated(url: string) {
  showAiImageModal.value = false
  refresh()
  toast.add({ title: 'Image saved to media library', color: 'success', description: url.slice(0, 60) })
}

// Copied as a full address (a site-relative /_nuxflow/media/… link is no use pasted into an
// email or another site). Not useAdminAction(): no request, just the clipboard.
async function copyUrl(url: string) {
  const full = /^https?:\/\//.test(url) ? url : new URL(url, window.location.origin).href
  try {
    await window.navigator.clipboard.writeText(full)
    toast.add({ title: 'Link copied', description: full, color: 'success' })
  }
  catch {
    toast.add({ title: "Couldn't copy the link", description: full, color: 'error' })
  }
}
</script>

<template>
  <div class="space-y-4">
    <AdminMediaStorageWarning />

    <UAlert v-if="mediaError" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(mediaError, 'Could not load the media library')" />

    <div class="flex flex-wrap items-center justify-between gap-2">
      <h1 class="text-xl font-bold text-gray-900 dark:text-white">Media library</h1>
      <div class="flex flex-wrap items-center gap-2">
        <UButton
          v-if="can('author')"
          icon="i-lucide-image-plus"
          variant="outline"
          size="sm"
          title="Generate an image with AI"
          @click="showAiImageModal = true"
        >
          AI Image
        </UButton>
        <UButton
          v-if="can('editor')"
          icon="i-lucide-scaling"
          variant="outline"
          size="sm"
          :loading="bulkVariantsLoading"
          title="Generate responsive WebP thumbnails and sizes for older or imported images"
          @click="runBulkImageVariants"
        >
          {{ bulkVariantsLabel }}
        </UButton>
        <UButton
          v-if="can('editor')"
          icon="i-lucide-sparkles"
          variant="outline"
          size="sm"
          :loading="bulkAltLoading"
          title="Generate alt text for all images missing it"
          @click="runBulkAltText"
        >
          {{ bulkAltLabel }}
        </UButton>
        <UButton v-if="can('author')" icon="i-lucide-upload" :loading="uploading" @click="chooseFiles">
          Upload
        </UButton>
      </div>
      <input ref="fileInput" type="file" multiple class="sr-only" @change="handleUpload">
    </div>

    <div class="flex flex-col md:flex-row gap-4 md:items-start">
      <AdminMediaFolderSidebar
        ref="folderSidebar"
        :folders="folders"
        :unfoldered-count="unfolderedCount"
        :total-files-count="allFilesCount"
        :selected-folder-id="selectedFolderId"
        :creating-folder="creatingFolder"
        :new-folder-name="newFolderName"
        :can-manage="can('editor')"
        @select="(id: string | null | undefined) => (selectedFolderId = id)"
        @update:new-folder-name="(v: string) => (newFolderName = v)"
        @start-create="startCreatingFolder"
        @submit-create="createFolder"
        @cancel-create="cancelCreatingFolder"
        @delete="deleteFolder"
        @edit="startEditFolder"
        @drop-files="moveFilesToFolder"
      />

      <!-- Main content -->
      <div class="flex-1 min-w-0 space-y-4">
        <!-- Drop zone -->
        <div
          v-if="can('author')"
          class="border-2 border-dashed border-gray-200 dark:border-gray-700 rounded-xl p-6 text-center transition-colors hover:border-primary-400 cursor-pointer"
          @dragover.prevent
          @drop="onDrop"
          @click="chooseFiles"
        >
          <UIcon name="i-lucide-upload-cloud" class="w-7 h-7 text-gray-300 mx-auto mb-1" />
          <p class="text-sm text-gray-400">Drop files here or <span class="text-primary-500">browse</span></p>
          <p class="text-xs text-gray-300 mt-0.5">Max {{ MAX_UPLOAD_MB }} MB per file</p>
        </div>

        <AdminMediaUploadProgress
          v-if="uploadRows.length"
          :rows="uploadRows"
          :uploading="uploading"
          :summary="uploadSummary"
          @hide="uploadRows = []"
        />

        <AdminMediaToolbar
          v-model:search="search"
          v-model:kind="kind"
          v-model:sort="sort"
          v-model:view-mode="viewMode"
          :page-range-text="pageRangeText"
        />

        <AdminMediaBulkBar
          v-if="selectedIds.size"
          v-model:folder="bulkFolder"
          :count="selectedIds.size"
          :folder-options="folderOptions"
          :busy="isRunning('bulk')"
          @move="bulkMove"
          @delete="bulkDelete"
          @clear="clearSelection"
        />

        <AdminMediaGrid
          v-if="files.length && viewMode === 'grid'"
          :files="files"
          :selected-ids="selectedIds"
          :can-manage="can('editor')"
          @open="openDetail"
          @toggle="toggleFile"
          @dragstart="onMediaDragStart"
          @copy="copyUrl"
        />
        <AdminMediaTable
          v-else-if="files.length && viewMode === 'list'"
          :files="files"
          :selected-ids="selectedIds"
          :can-manage="can('editor')"
          @open="openDetail"
          @toggle="toggleFile"
          @dragstart="onMediaDragStart"
          @copy="copyUrl"
        />

        <div v-if="totalFiles > MEDIA_PAGE_SIZE" class="flex justify-center pt-2">
          <UPagination v-model:page="mediaPage" :total="totalFiles" :items-per-page="MEDIA_PAGE_SIZE" />
        </div>

        <div v-else-if="!files.length && !mediaError" class="text-center py-12 text-gray-400">
          <UIcon name="i-lucide-image" class="w-10 h-10 mx-auto mb-2 opacity-50" />
          <p class="text-sm">{{ emptyText }}</p>
        </div>
      </div>
    </div>

    <AdminMediaDetailPanel
      v-model:open="showDetail"
      v-model:form="detailForm"
      :file="detail"
      :folder-options="folderOptions"
      :loading="detailLoading"
      :saving="savingDetail"
      :deleting="deletingDetail"
      :replacing="replacingDetail"
      :can-delete="can('editor')"
      :can-edit="can('author')"
      :ai-loading="detailAiLoading"
      @save="saveDetail"
      @delete="deleteFile"
      @replace="replaceDetailFile"
      @generate-alt-text="generateDetailAltText"
    />

    <!-- AI image generation modal -->
    <UModal v-model:open="showAiImageModal" title="Generate image with AI">
      <template #body>
        <MediaAiGenerateImageModal
          @generated="(url: string) => onAiImageGenerated(url)"
          @close="showAiImageModal = false"
        />
      </template>
    </UModal>

    <AdminMediaFolderEditModal
      v-model:folder="editingFolder"
      :parent-options="editParentOptions"
      :saving="isRunning('saveFolder')"
      @save="saveFolder"
    />
  </div>
</template>

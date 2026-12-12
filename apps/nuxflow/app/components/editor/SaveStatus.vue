<script setup lang="ts">
// What the editor's save state really is: "Unsaved" used to show on an item that had no
// changes, and "Saved 10:31" while edits were still waiting for the next autosave.
defineProps<{
  saving: boolean
  error: string
  lastSaved: Date | null
  /** There are changes not saved yet. */
  dirty?: boolean
  /** The item has never been saved (a new page or post). */
  isNew?: boolean
  /** A live page has saved changes that aren't on the site until Update. */
  notLive?: boolean
  /** Autosave is holding back because a picture or video was removed (QA BUG-006). */
  mediaRemoved?: boolean
}>()
</script>

<template>
  <span class="text-sm text-gray-400">
    <span v-if="saving">Saving…</span>
    <span v-else-if="error" class="text-red-500">{{ error }}</span>
    <span v-else-if="isNew" class="text-gray-400">Not saved yet</span>
    <span v-else-if="dirty && mediaRemoved" class="text-amber-600 dark:text-amber-400" data-testid="media-removed-unsaved">Unsaved: a picture or video was removed. Press Save to keep that.</span>
    <span v-else-if="dirty" class="text-amber-600 dark:text-amber-400">Unsaved changes</span>
    <span v-else-if="notLive" class="text-amber-600 dark:text-amber-400" data-testid="changes-not-live">Changes not live yet</span>
    <span v-else-if="lastSaved">Saved {{ lastSaved.toLocaleTimeString() }}</span>
    <span v-else>All changes saved</span>
  </span>
</template>

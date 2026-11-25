<script setup lang="ts">
import { durationSeconds, formatDuration, type EpisodeType } from '#shared/lib/podcast'

// A podcast episode's audio and numbers (Settings → Podcast), kept in the item's
// `settings.podcast` and saved with it. The feed (/podcast.xml) and the site-wide player
// read it (shared/lib/podcast.ts parseEpisode()).

export interface EpisodeForm {
  audioUrl: string
  duration: string
  episode: number | null
  season: number | null
  explicit: boolean
  artwork: string
  episodeType: EpisodeType
}

defineProps<{ disabled?: boolean }>()
const model = defineModel<EpisodeForm>({ required: true })
const showAudioPicker = ref(false)
const showArtworkPicker = ref(false)
const durationProblem = computed(() => (model.value.duration && durationSeconds(model.value.duration) === null ? 'Use minutes:seconds, such as 45:10 or 1:02:03' : ''))

const episodeTypeItems = [
  { label: 'Full episode', value: 'full' },
  { label: 'Trailer', value: 'trailer' },
  { label: 'Bonus', value: 'bonus' },
]

function setNumber(key: 'episode' | 'season', value: string | number) {
  const n = Number(value)
  model.value = { ...model.value, [key]: String(value).trim() && Number.isInteger(n) && n > 0 ? n : null }
}

function onAudioMetadata(e: Event) {
  if (model.value.duration) return
  const el = e.target as HTMLAudioElement | null
  if (!el || !Number.isFinite(el.duration) || el.duration <= 0) return
  const formatted = formatDuration(el.duration)
  if (formatted) model.value = { ...model.value, duration: formatted }
}
</script>

<template>
  <div class="space-y-3">
    <p class="text-xs font-semibold text-gray-400 uppercase tracking-wide">Podcast episode</p>
    <UFormField label="Audio file or URL" class="text-xs" hint="Pick an MP3/M4A from the Media Library, or paste an external audio URL for large episodes">
      <div class="space-y-2">
        <UInput
          v-model="model.audioUrl"
          placeholder="https://cdn.example.com/episode-1.mp3"
          class="w-full text-sm"
          :disabled="disabled"
        />
        <audio
          v-if="model.audioUrl"
          :src="model.audioUrl"
          controls
          preload="metadata"
          class="w-full h-9"
          @loadedmetadata="onAudioMetadata"
        />
        <div class="flex gap-2">
          <UButton size="xs" variant="outline" icon="i-lucide-file-audio" :disabled="disabled" @click="showAudioPicker = true">{{ model.audioUrl ? 'Choose from library' : 'Choose audio' }}</UButton>
          <UButton v-if="model.audioUrl" size="xs" variant="ghost" color="neutral" :disabled="disabled" @click="model = { ...model, audioUrl: '' }">Remove</UButton>
        </div>
      </div>
    </UFormField>
    <UFormField label="Length" class="text-xs" hint="Filled automatically when the audio loads, or enter manually" :error="durationProblem || undefined">
      <UInput v-model="model.duration" placeholder="45:10" class="w-full text-sm" :disabled="disabled" />
    </UFormField>
    <UFormField label="Episode type" class="text-xs">
      <USelect v-model="model.episodeType" :items="episodeTypeItems" class="w-full" :disabled="disabled" />
    </UFormField>
    <div class="grid grid-cols-2 gap-2">
      <UFormField label="Episode" class="text-xs">
        <UInput :model-value="model.episode === null ? '' : String(model.episode)" type="number" min="1" class="w-full text-sm" :disabled="disabled" @update:model-value="setNumber('episode', $event)" />
      </UFormField>
      <UFormField label="Season" class="text-xs">
        <UInput :model-value="model.season === null ? '' : String(model.season)" type="number" min="1" class="w-full text-sm" :disabled="disabled" @update:model-value="setNumber('season', $event)" />
      </UFormField>
    </div>
    <UFormField label="Episode artwork" class="text-xs" hint="Optional square cover for this episode (otherwise uses the post's featured image)">
      <div class="space-y-2">
        <img v-if="model.artwork" :src="model.artwork" alt="Episode artwork" class="w-16 h-16 rounded-lg object-cover border border-gray-200 dark:border-gray-700">
        <div class="flex gap-2">
          <UButton size="xs" variant="outline" icon="i-lucide-image" :disabled="disabled" @click="showArtworkPicker = true">{{ model.artwork ? 'Change artwork' : 'Choose artwork' }}</UButton>
          <UButton v-if="model.artwork" size="xs" variant="ghost" color="neutral" :disabled="disabled" @click="model = { ...model, artwork: '' }">Remove</UButton>
        </div>
      </div>
    </UFormField>
    <UCheckbox v-model="model.explicit" label="Explicit" :disabled="disabled" />

    <UModal v-model:open="showAudioPicker" title="Choose the episode's audio">
      <template #body>
        <EditorMediaPicker kind="audio" @select="(f: { url: string }) => { model = { ...model, audioUrl: f.url }; showAudioPicker = false }" />
      </template>
    </UModal>

    <UModal v-model:open="showArtworkPicker" title="Choose episode artwork">
      <template #body>
        <EditorMediaPicker kind="image" @select="(f: { url: string }) => { model = { ...model, artwork: f.url }; showArtworkPicker = false }" />
      </template>
    </UModal>
  </div>
</template>

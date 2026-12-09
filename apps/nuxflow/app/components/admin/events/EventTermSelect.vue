<script setup lang="ts">
// Picks terms from the taxonomies that apply to events (a class's type, level and so on),
// for rules such as which classes a pass can be spent on. A small multi-select rather than
// the post editor's EditorTermPicker, which can't be created inside a modal.
const selected = defineModel<string[]>({ required: true })

defineProps<{ placeholder?: string }>()

interface Option { label: string; value: string }
const options = ref<Option[]>([])
const loading = ref(true)

onMounted(async () => {
  try {
    const { taxonomies } = await $fetch<{ taxonomies: AdminTaxonomy[] }>('/api/v1/taxonomies')
    const forEvents = taxonomies.filter(t => t.contentTypes.length === 0 || t.contentTypes.includes('event'))
    const lists = await Promise.all(forEvents.map(async (tax) => {
      const url = `/api/v1/taxonomies/${tax.id}/terms?lean=1`
      const { terms } = await $fetch<{ terms: Pick<AdminTerm, 'id' | 'name'>[] }>(url)
      return terms.map(term => ({ label: forEvents.length > 1 ? `${tax.name}: ${term.name}` : term.name, value: term.id }))
    }))
    options.value = lists.flat()
  }
  catch {
    options.value = []
  }
  finally {
    loading.value = false
  }
})
</script>

<template>
  <USelectMenu
    v-model="selected"
    :items="options"
    value-key="value"
    multiple
    :loading="loading"
    :placeholder="placeholder ?? 'Any class'"
    class="w-full"
    data-testid="event-term-select"
  />
</template>

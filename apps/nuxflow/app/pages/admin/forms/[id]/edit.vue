<script setup lang="ts">
import { FORM_FILE_RULES_TEXT } from '#shared/lib/form-files'
import { SHOW_IF_OPS, describeShowIf, parseShowIf } from '#shared/lib/form-logic'
import type { AdminForm, AdminFormField, FormFieldType, FormStatus } from '#shared/lib/form-types'
import { slugify } from '#shared/lib/slug'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Edit form' })

const route = useRoute()
const id = route.params.id as string
const isNew = id === 'new'

const fieldTypes: { label: string; type: FormFieldType; icon: string }[] = [
  { label: 'Short text', type: 'text', icon: 'i-lucide-type' },
  { label: 'Long text', type: 'textarea', icon: 'i-lucide-align-left' },
  { label: 'Email', type: 'email', icon: 'i-lucide-mail' },
  { label: 'Number', type: 'number', icon: 'i-lucide-hash' },
  { label: 'Select', type: 'select', icon: 'i-lucide-chevrons-up-down' },
  { label: 'Radio', type: 'radio', icon: 'i-lucide-circle-dot' },
  { label: 'Checkbox', type: 'checkbox', icon: 'i-lucide-check-square' },
  { label: 'Date', type: 'date', icon: 'i-lucide-calendar' },
  { label: 'File upload', type: 'file', icon: 'i-lucide-upload' },
  { label: 'Signature', type: 'signature', icon: 'i-lucide-signature' },
  { label: 'Privacy consent', type: 'consent', icon: 'i-lucide-shield-check' },
  { label: 'Hidden', type: 'hidden', icon: 'i-lucide-eye-off' },
  // Computed fields evaluate their `formula` expression client-side, substituting
  // {{fieldName}} with sibling field values — see FormsFieldsComputedField.vue
  // and DynamicFormBlock.vue's evaluateFormula().
  { label: 'Computed', type: 'computed', icon: 'i-lucide-function-square' },
  // Not a question: starts the next page of a multi-step form (shared/lib/form-logic.ts).
  { label: 'Step (new page)', type: 'step', icon: 'i-lucide-square-split-vertical' },
]

// Field types whose value editing UI is a free-text option list (label/value pairs).
const OPTION_TYPES = ['select', 'radio', 'checkbox']
// Field types that take a placeholder shown in the empty input.
const PLACEHOLDER_TYPES = ['text', 'email', 'number', 'textarea']

// What the notification controls hold (the saved form's may be partly unset).
interface NotificationsConfig {
  enabled: boolean
  email: string
  autoresponderEnabled: boolean
  autoresponderSubject: string
  autoresponderBody: string
}

const name = ref('Untitled form')
const slug = ref('untitled-form')
const fields = ref<AdminFormField[]>([])
const notifications = ref<NotificationsConfig>({
  enabled: false,
  email: '',
  autoresponderEnabled: false,
  autoresponderSubject: '',
  autoresponderBody: '',
})
const hasEmailField = computed(() => fields.value.some(f => f.type === 'email'))
const status = ref<FormStatus>('active')
const successMessage = ref('')
const redirectUrl = ref('')
const selectedField = ref<AdminFormField | null>(null)
const { run, isRunning } = useAdminAction()
// Once someone edits the address by hand, the name stops rewriting it.
const slugTouched = ref(!isNew)

const STATUS_ITEMS: { label: string; value: FormStatus; description: string }[] = [
  { label: 'Live', value: 'active', description: 'Visitors can fill it in.' },
  { label: 'Draft', value: 'draft', description: 'Hidden from visitors while you build it.' },
  { label: 'Closed', value: 'closed', description: 'Shown as closed; no new submissions.' },
]

// server: false — this endpoint requires an editor session; the SSR $fetch
// never carries the browser session cookie (same reasoning as the content
// editor at app/pages/admin/content/[id].vue), so skip the server fetch and
// always load on the client where the cookie is present.
const { data: existingForm } = await useAsyncData(
  `form-edit-${id}`,
  () => isNew ? Promise.resolve(null) : $fetch<AdminForm>(`/api/v1/forms/${id}`),
  { server: false },
)

let formSeeded = false
watch(existingForm, (val) => {
  if (!val || formSeeded) return
  formSeeded = true
  name.value = val.name
  slug.value = val.slug
  status.value = val.status
  successMessage.value = val.successMessage ?? ''
  redirectUrl.value = val.redirectUrl ?? ''
  fields.value = val.fields ?? []
  notifications.value = {
    enabled: val.notifications?.enabled ?? false,
    email: val.notifications?.email ?? '',
    autoresponderEnabled: val.notifications?.autoresponderEnabled ?? false,
    autoresponderSubject: val.notifications?.autoresponderSubject ?? '',
    autoresponderBody: val.notifications?.autoresponderBody ?? '',
  }
}, { immediate: true })

watch(name, (v) => {
  if (!slugTouched.value) slug.value = slugify(v) || 'form'
})

function addField(type: FormFieldType) {
  const label = fieldTypes.find(f => f.type === type)?.label ?? type
  const field: AdminFormField = { id: `field_${Date.now()}`, type, label, name: type + '_' + fields.value.length, required: false }
  if (OPTION_TYPES.includes(type)) {
    field.options = type === 'checkbox'
      ? [{ label: 'Yes', value: 'yes' }]
      : [{ label: 'Option 1', value: 'option_1' }, { label: 'Option 2', value: 'option_2' }]
  }
  fields.value.push(field)
  selectedField.value = field
}

function moveField(index: number, by: -1 | 1) {
  const to = index + by
  if (to < 0 || to >= fields.value.length) return
  const list = [...fields.value]
  const [moved] = list.splice(index, 1)
  list.splice(to, 0, moved!)
  fields.value = list
}

// ── "Show this field only when…" ────────────────────────────────────────────
// A condition can only look at questions above this one (steps and computed fields can't
// be answered by the visitor), which also rules out loops.
const conditionTargets = computed(() => {
  const sel = selectedField.value
  if (!sel) return []
  const index = fields.value.findIndex(f => f.id === sel.id)
  return fields.value.slice(0, Math.max(0, index)).filter(f => !['step', 'computed', 'hidden', 'signature', 'file'].includes(f.type))
})
const conditionTarget = computed(() => fields.value.find(f => f.name === selectedField.value?.showIf?.field) ?? null)
const conditionNeedsValue = computed(() => SHOW_IF_OPS.find(o => o.value === selectedField.value?.showIf?.op)?.needsValue ?? false)

function toggleCondition(on: boolean) {
  if (!selectedField.value) return
  selectedField.value.showIf = on && conditionTargets.value[0]
    ? { field: conditionTargets.value[0].name, op: 'equals', value: '' }
    : null
}

function conditionText(field: AdminFormField): string {
  const cond = parseShowIf(field.showIf)
  return cond ? describeShowIf(cond, fields.value) : ''
}

function removeField(id: string) {
  fields.value = fields.value.filter(f => f.id !== id)
  if (selectedField.value?.id === id) selectedField.value = null
}

function addOption(field: AdminFormField) {
  if (!field.options) field.options = []
  const n = field.options.length + 1
  field.options.push({ label: `Option ${n}`, value: `option_${n}` })
}

function removeOption(field: AdminFormField, index: number) {
  field.options?.splice(index, 1)
}

async function save() {
  await run(async () => {
    const body = {
      name: name.value,
      slug: slug.value,
      status: status.value,
      fields: fields.value,
      successMessage: successMessage.value,
      redirectUrl: redirectUrl.value,
      notifications: {
        enabled: notifications.value.enabled,
        email: notifications.value.email || undefined,
        autoresponderEnabled: notifications.value.autoresponderEnabled,
        autoresponderSubject: notifications.value.autoresponderSubject.trim() || undefined,
        autoresponderBody: notifications.value.autoresponderBody.trim() || undefined,
      },
    }
    if (isNew) {
      const result = await $fetch<{ id: string }>('/api/v1/forms', { method: 'POST', body })
      await navigateTo(`/admin/forms/${result.id}/edit`, { replace: true })
    } else {
      const url: string = `/api/v1/forms/${id}`
      await $fetch<Record<string, unknown>>(url, { method: 'PATCH', body })
    }
  }, { successTitle: 'Form saved', errorTitle: "Couldn't save the form", key: 'save' })
}
</script>

<template>
  <div class="flex flex-col lg:flex-row gap-6 h-full">
    <!-- Three columns from lg up; on a phone they stack (QA BUG-019: Save was off screen and
         the name box 25px wide). -->
    <!-- Field palette -->
    <aside class="lg:w-52 shrink-0">
      <p class="text-xs font-semibold text-gray-400 uppercase tracking-wide mb-2">Add field</p>
      <div class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-1 gap-1">
      <button
        v-for="ft in fieldTypes"
        :key="ft.type"
        class="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
        @click="addField(ft.type)"
      >
        <UIcon :name="ft.icon" class="w-4 h-4 shrink-0" />
        {{ ft.label }}
      </button>
      </div>
    </aside>

    <!-- Canvas -->
    <div class="flex-1 min-w-0 space-y-4">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <UInput v-model="name" class="flex-1 min-w-48 text-lg font-bold border-0 shadow-none" aria-label="Form name" />
        <div class="flex gap-2">
          <UButton :to="`/admin/forms/${id}/submissions`" variant="outline" icon="i-lucide-inbox" size="sm">Submissions</UButton>
          <UButton :loading="isRunning('save')" @click="save">Save form</UButton>
        </div>
      </div>

      <div class="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-800 min-h-96 p-4 space-y-3">
        <div
          v-for="(field, index) in fields"
          :key="field.id"
          class="flex items-center gap-3 p-3 rounded-lg border cursor-pointer transition-colors"
          :class="selectedField?.id === field.id
            ? 'border-primary-400 bg-primary-50 dark:bg-primary-950'
            : 'border-gray-200 dark:border-gray-700 hover:border-gray-300'"
          @click="selectedField = field"
        >
          <div class="flex flex-col">
            <UButton variant="ghost" size="xs" color="neutral" icon="i-lucide-chevron-up" :disabled="index === 0" :aria-label="`Move ${field.label} up`" @click.stop="moveField(index, -1)" />
            <UButton variant="ghost" size="xs" color="neutral" icon="i-lucide-chevron-down" :disabled="index === fields.length - 1" :aria-label="`Move ${field.label} down`" @click.stop="moveField(index, 1)" />
          </div>
          <div class="flex-1">
            <p v-if="field.type === 'step'" class="text-xs font-semibold uppercase tracking-wide text-primary-600 dark:text-primary-400">
              New step
            </p>
            <p class="text-sm font-medium text-gray-900 dark:text-white">{{ field.label }}</p>
            <p v-if="field.type !== 'step'" class="text-xs text-gray-400">{{ field.type }}<span v-if="field.required" class="text-red-400 ml-1">*</span></p>
            <p v-if="conditionText(field)" class="text-xs text-amber-600 dark:text-amber-400 mt-0.5">{{ conditionText(field) }}</p>
          </div>
          <UButton variant="ghost" size="xs" icon="i-lucide-trash-2" color="error" @click.stop="removeField(field.id)" />
        </div>

        <div v-if="!fields.length" class="text-center py-12 text-gray-400">
          <UIcon name="i-lucide-list-plus" class="w-8 h-8 mx-auto mb-2 opacity-50" />
          <p class="text-sm">Click a field type on the left to add it</p>
        </div>
      </div>

      <!-- Publishing and what happens after submit -->
      <div class="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-800 p-4 space-y-4">
        <p class="text-xs font-semibold text-gray-400 uppercase tracking-wide">Form settings</p>
        <div class="grid gap-4 sm:grid-cols-2">
          <UFormField label="Status" :description="STATUS_ITEMS.find(s => s.value === status)?.description">
            <USelect v-model="status" :items="STATUS_ITEMS" class="w-full" />
          </UFormField>
          <UFormField label="Form address" description="Pick this form in a Form block by this name.">
            <UInput v-model="slug" class="w-full font-mono" @update:model-value="slugTouched = true" />
          </UFormField>
        </div>
        <UFormField label="Message after submitting" description="Leave empty for “Thank you! Your submission has been received.”">
          <UTextarea v-model="successMessage" :rows="2" class="w-full" />
        </UFormField>
        <UFormField label="Or send people to a page" description="A page on your site, like /thanks, or a full https:// address. Replaces the message.">
          <UInput v-model="redirectUrl" placeholder="/thanks" class="w-full" />
        </UFormField>
      </div>

      <!-- Form settings -->
      <div class="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-800 p-4 space-y-3">
        <p class="text-xs font-semibold text-gray-400 uppercase tracking-wide">Submission notifications</p>
        <div class="flex items-center gap-3">
          <USwitch v-model="notifications.enabled" />
          <span class="text-sm text-gray-600 dark:text-gray-400">Email an admin when this form is submitted</span>
        </div>
        <UFormField v-if="notifications.enabled" label="Notify email (optional — defaults to the site's admin email)">
          <UInput v-model="notifications.email" size="sm" placeholder="admin@example.com" class="w-full max-w-sm" />
        </UFormField>

        <div class="border-t border-gray-200 dark:border-gray-800 pt-3 space-y-3">
          <div class="flex items-center gap-3">
            <USwitch v-model="notifications.autoresponderEnabled" />
            <span class="text-sm text-gray-600 dark:text-gray-400">Send a confirmation email to the person who submits this form</span>
          </div>
          <p v-if="notifications.autoresponderEnabled && !hasEmailField" class="text-xs text-amber-600 dark:text-amber-400">
            Add an Email field to this form so we know where to send the confirmation.
          </p>
          <template v-if="notifications.autoresponderEnabled">
            <UFormField label="Confirmation subject" description="Leave blank for “Thanks for your message — [Form name]”.">
              <UInput v-model="notifications.autoresponderSubject" size="sm" placeholder="Thanks for getting in touch" class="w-full" />
            </UFormField>
            <UFormField label="Confirmation message" description="Sent as plain text (never includes the visitor's own input). Blank lines start a new paragraph.">
              <UTextarea v-model="notifications.autoresponderBody" :rows="3" placeholder="Thank you for getting in touch. We have received your message and will reply soon." class="w-full" />
            </UFormField>
          </template>
        </div>
      </div>
    </div>

    <!-- Field settings panel -->
    <aside v-if="selectedField" class="w-full lg:w-64 shrink-0 space-y-3">
      <p class="text-xs font-semibold text-gray-400 uppercase tracking-wide">Field settings</p>
      <UFormField :label="selectedField.type === 'step' ? 'Step heading' : 'Label'">
        <UInput v-model="selectedField.label" size="sm" />
      </UFormField>
      <p v-if="selectedField.type === 'step'" class="text-xs text-gray-500">
        Everything below this, up to the next step, is shown on its own page with Next and Back buttons.
      </p>
      <template v-else>
        <UFormField label="Field name">
          <UInput v-model="selectedField.name" size="sm" />
        </UFormField>
        <UFormField label="Required">
          <USwitch v-model="selectedField.required" />
        </UFormField>

        <div class="space-y-2 rounded-lg border border-gray-200 dark:border-gray-800 p-2">
          <div class="flex items-center justify-between gap-2">
            <span class="text-xs font-medium text-gray-700 dark:text-gray-300">Show only when…</span>
            <USwitch
              :model-value="Boolean(selectedField.showIf)"
              :disabled="!selectedField.showIf && !conditionTargets.length"
              aria-label="Show this field only when an earlier answer matches"
              @update:model-value="toggleCondition"
            />
          </div>
          <p v-if="!selectedField.showIf && !conditionTargets.length" class="text-xs text-gray-400">Add a question above this one first.</p>
          <template v-if="selectedField.showIf">
            <USelect
              v-model="selectedField.showIf.field"
              size="sm"
              class="w-full"
              :items="conditionTargets.map(f => ({ label: f.label || f.name, value: f.name }))"
              aria-label="Question"
            />
            <USelect v-model="selectedField.showIf.op" size="sm" class="w-full" :items="SHOW_IF_OPS.map(o => ({ label: o.label, value: o.value }))" aria-label="Condition" />
            <template v-if="conditionNeedsValue">
              <USelect
                v-if="conditionTarget?.options?.length"
                v-model="selectedField.showIf.value"
                size="sm"
                class="w-full"
                :items="conditionTarget.options.map(o => ({ label: o.label || o.value, value: o.value }))"
                aria-label="Answer"
              />
              <UInput v-else v-model="selectedField.showIf.value" size="sm" placeholder="Answer" aria-label="Answer" />
            </template>
            <p class="text-xs text-gray-400">Hidden questions aren't required, and their answers aren't kept.</p>
          </template>
        </div>
      </template>

      <UFormField v-if="PLACEHOLDER_TYPES.includes(selectedField.type)" label="Placeholder">
        <UInput v-model="selectedField.placeholder" size="sm" />
      </UFormField>
      <UFormField v-if="selectedField.type === 'consent'" label="Privacy policy URL" hint="Defaults to /privacy">
        <UInput v-model="selectedField.placeholder" placeholder="/privacy" size="sm" />
      </UFormField>

      <div v-if="OPTION_TYPES.includes(selectedField.type)" class="space-y-2">
        <p class="text-xs font-semibold text-gray-400 uppercase tracking-wide">Options</p>
        <div v-for="(opt, index) in selectedField.options ?? []" :key="index" class="flex items-center gap-1">
          <UInput v-model="opt.label" size="sm" placeholder="Label" class="w-1/2" />
          <UInput v-model="opt.value" size="sm" placeholder="Value" class="w-1/2" />
          <UButton variant="ghost" size="xs" icon="i-lucide-x" color="error" @click="removeOption(selectedField, index)" />
        </div>
        <UButton variant="outline" size="xs" icon="i-lucide-plus" @click="addOption(selectedField)">Add option</UButton>
      </div>

      <UFormField v-if="selectedField.type === 'computed'" label="Formula" hint="Use {{fieldName}} to reference other fields">
        <UInput v-model="selectedField.formula" size="sm" placeholder="{{price}} * {{qty}}" />
      </UFormField>

      <p v-if="selectedField.type === 'file'" class="text-xs text-gray-500">
        {{ FORM_FILE_RULES_TEXT }} Files are kept privately on your site and count towards its storage. Open a submission to download them.
      </p>

      <UFormField v-if="selectedField.type === 'hidden'" label="Default value" hint="Used as this hidden field's fixed value">
        <UInput v-model="selectedField.placeholder" size="sm" />
      </UFormField>
    </aside>
  </div>
</template>

<script setup lang="ts">
import type { AiState, CloudflareMediaState } from '~/types/admin-settings'
import { AI_PROVIDER_MODELS, type ConfigurableAiProvider } from '#shared/lib/ai-models'

const ai = defineModel<AiState>('ai', { required: true })
// Shared with the Media tab (same `cloudflare.account_id` setting): AI Gateway's URL needs it
// too, so it's here as well rather than sending the admin to another tab to find it.
const cloudflare = defineModel<CloudflareMediaState>('cloudflare', { required: true })
const props = withDefaults(defineProps<{
  /** False for a customer site on a hosting platform, which isn't offered Ollama. */
  ollamaAvailable?: boolean
  /** Set for a customer site on a hosting platform (see SiteSettingsResponse.hostedAi). */
  hostedAi?: { included: boolean } | null
  /** Site's AI usage so far this calendar month (UTC). */
  aiUsage?: { monthCalls: number; monthCredits: number; monthVisitorCredits: number; monthChatCredits: number } | null
}>(), { ollamaAvailable: true, hostedAi: null, aiUsage: null })

const workersAiNotice = computed(() => {
  if (!props.hostedAi) {
    return 'Runs on your own Cloudflare account via the Workers AI binding. Includes a free daily usage allowance; usage beyond that bills to your Cloudflare account at a fraction of a cent. Needs the [ai] block in wrangler.toml uncommented, and the Workers Paid plan this project already requires.'
  }
  if (!props.hostedAi.included) {
    return "Your site has no hosting plan, so the platform's AI isn't included. Choose a provider below and add your own API key to use AI. Making images needs your own OpenAI or Gemini key."
  }
  return "Included with your hosting plan and counted as AI credits — your dashboard's Your plan card shows how many are left this month. If they run out, add your own key from one of the providers below. Images are made with your own OpenAI or Gemini key when you've added one, otherwise with the included AI (10 credits per image)."
})

const allProviderOptions = [
  { label: 'Cloudflare Workers AI (recommended)', value: 'workers-ai' },
  { label: 'OpenAI', value: 'openai' },
  { label: 'Anthropic', value: 'anthropic' },
  { label: 'Google Gemini', value: 'gemini' },
  { label: 'DeepSeek', value: 'deepseek' },
  { label: 'Ollama (self-hosted)', value: 'ollama' },
]
const aiProviderOptions = computed(() => props.ollamaAvailable ? allProviderOptions : allProviderOptions.filter(o => o.value !== 'ollama'))

const providerModels = computed(() => {
  const key = ai.value.provider as ConfigurableAiProvider
  return key in AI_PROVIDER_MODELS ? AI_PROVIDER_MODELS[key] : null
})

// Switching providers clears any custom model IDs so an OpenAI model name isn't accidentally
// sent to Anthropic (or vice versa).
watch(() => ai.value.provider, (next, prev) => {
  if (prev && next !== prev) {
    ai.value.modelFast = ''
    ai.value.modelSmart = ''
  }
})

// Saved on its own, never by the page's shared Save. That one sends every tab, so it used to
// write a provider on sites that had never chosen one, moving them off Workers AI.
const { run, isRunning } = useAdminAction()
async function save() {
  await run(async () => {
    await $fetch<Record<string, unknown>>('/api/v1/settings', {
      method: 'PATCH',
      // Ollama's address and model only for Ollama: the form shows example values for them,
      // which used to be saved for every provider.
      body: {
        ai: ai.value.provider === 'ollama' ? ai.value : { ...ai.value, ollamaBaseUrl: undefined, ollamaModel: undefined },
        cloudflare: { accountId: cloudflare.value.accountId },
      },
    })
    // Refresh cached AdminAccess so editor screens reflect the new AI on/off state immediately.
    useAdminAccessState().value = undefined
    void fetchAdminAccess()
  }, { successTitle: 'AI settings saved', errorTitle: "Couldn't save AI settings", key: 'save' })
}

// Not useAdminAction(): the result is shown inline next to the button.
const testing = ref(false)
const testResult = ref<'ok' | 'error' | null>(null)
const testError = ref('')
async function test() {
  testing.value = true
  testResult.value = null
  testError.value = ''
  try {
    await $fetch<Record<string, unknown>>('/api/v1/ai/improve', { method: 'POST', body: { text: 'Hello world' } })
    testResult.value = 'ok'
  }
  catch (err) {
    testResult.value = 'error'
    testError.value = getErrorMessage(err, 'Could not reach the AI provider')
  }
  finally {
    testing.value = false
  }
}

// Flags an address the Worker can never reach (see the template note).
const isLocalOllamaUrl = computed(() => {
  try {
    const host = new URL(ai.value.ollamaBaseUrl || 'http://localhost').hostname
    return host === 'localhost' || host.endsWith('.local') || host.endsWith('.localhost')
      || /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|0\.)/.test(host) || host === '[::1]'
  }
  catch {
    return false
  }
})
</script>

<template>
  <div class="space-y-4">
    <UCard>
      <template #header><p class="text-sm font-semibold text-gray-900 dark:text-white">AI Configuration</p></template>
      <div class="space-y-4">
        <div class="flex items-start justify-between gap-4 pb-3 border-b border-gray-200 dark:border-gray-800">
          <div>
            <p class="text-sm font-medium text-gray-900 dark:text-white">Enable AI features</p>
            <p class="text-xs text-gray-500 mt-0.5">
              Turn off to disable writing tools, page generation, translation, image descriptions, and background AI checks for this site.
            </p>
          </div>
          <USwitch v-model="ai.enabled" aria-label="Enable AI features" />
        </div>

        <UFormField label="Provider">
          <USelect v-model="ai.provider" :items="aiProviderOptions" :disabled="!ai.enabled" class="w-full" />
        </UFormField>

        <!-- These two can't read images, so the image features have no model to use. -->
        <UAlert
          v-if="ai.provider === 'deepseek' || ai.provider === 'ollama'"
          color="warning"
          variant="soft"
          icon="i-lucide-image-off"
          :description="`${ai.provider === 'deepseek' ? 'DeepSeek' : 'Ollama'} can't look at pictures, so writing alt text, suggesting focal points and other image features won't work with it. Choose Workers AI, OpenAI, Anthropic or Gemini for those.`"
        />

        <UAlert
          v-if="ai.provider === 'workers-ai'"
          icon="i-simple-icons-cloudflare"
          variant="soft"
          :color="hostedAi && !hostedAi.included ? 'warning' : 'info'"
          :title="hostedAi && !hostedAi.included ? 'Needs your own key' : 'No API key needed'"
          :description="workersAiNotice"
        />
        <!-- Smart search, dictation and Listen only run on Workers AI, whatever is chosen here. -->
        <p v-if="hostedAi && ai.provider !== 'workers-ai'" class="text-sm text-gray-500">
          Your own key covers the writing tools, page generation, translation, image descriptions and spam checks, and none of that is
          counted against your plan. Smart search, dictation and "Listen to this article" only run on Workers AI, so they still use your plan's AI credits.
        </p>

        <template v-if="ai.provider === 'openai'">
          <UFormField label="OpenAI API Key">
            <UInput v-model="ai.openaiApiKey" type="password" placeholder="sk-..." />
          </UFormField>
        </template>

        <template v-if="ai.provider === 'anthropic'">
          <UFormField label="Anthropic API Key">
            <UInput v-model="ai.anthropicApiKey" type="password" placeholder="sk-ant-..." />
          </UFormField>
        </template>

        <template v-if="ai.provider === 'gemini'">
          <UFormField label="Google Gemini API Key">
            <UInput v-model="ai.geminiApiKey" type="password" placeholder="AIza..." />
          </UFormField>
        </template>

        <template v-if="ai.provider === 'deepseek'">
          <UFormField label="DeepSeek API Key">
            <UInput v-model="ai.deepseekApiKey" type="password" placeholder="sk-..." />
          </UFormField>
        </template>

        <template v-if="ai.provider === 'ollama'">
          <UAlert
            v-if="isLocalOllamaUrl"
            color="warning"
            variant="soft"
            icon="i-lucide-triangle-alert"
            title="This address can't be reached from Cloudflare"
            description="NuxFlow runs on Cloudflare's network, so localhost and private addresses never reach your machine. Expose Ollama at a public HTTPS address (for example with a Cloudflare Tunnel) and enter that here."
          />
          <UFormField label="Ollama Base URL" help="A public HTTPS address — Cloudflare's servers make the request, not your browser.">
            <UInput v-model="ai.ollamaBaseUrl" class="w-full" placeholder="https://ollama.example.com" />
          </UFormField>
          <UFormField label="Ollama Model">
            <UInput v-model="ai.ollamaModel" placeholder="llama3.2" />
          </UFormField>
        </template>

        <div v-if="providerModels && ai.enabled" class="pt-3 border-t border-gray-200 dark:border-gray-800 space-y-3">
          <div class="flex items-center justify-between gap-2">
            <div>
              <p class="text-xs font-semibold text-gray-500 uppercase tracking-wide">Model overrides (optional)</p>
              <p class="text-xs text-gray-500 mt-0.5">Leave blank to use NuxFlow's built-in defaults for this provider.</p>
            </div>
            <UButton
              v-if="ai.modelFast || ai.modelSmart"
              size="xs"
              variant="ghost"
              color="neutral"
              @click="ai.modelFast = ''; ai.modelSmart = ''"
            >
              Reset to defaults
            </UButton>
          </div>
          <div class="grid gap-3 sm:grid-cols-2">
            <UFormField label="Fast model" hint="Grammar, improve, SEO suggestions">
              <UInput
                v-model="ai.modelFast"
                :placeholder="providerModels.fast"
                list="ai-fast-model-suggestions"
                class="w-full font-mono text-xs"
              />
              <datalist id="ai-fast-model-suggestions">
                <option v-for="m in providerModels.suggestions.fast" :key="m" :value="m" />
              </datalist>
            </UFormField>
            <UFormField label="Smart / vision model" hint="Page generation, translation, alt text">
              <UInput
                v-model="ai.modelSmart"
                :placeholder="providerModels.smart"
                list="ai-smart-model-suggestions"
                class="w-full font-mono text-xs"
              />
              <datalist id="ai-smart-model-suggestions">
                <option v-for="m in providerModels.suggestions.smart" :key="m" :value="m" />
              </datalist>
            </UFormField>
          </div>
        </div>
      </div>
    </UCard>

    <UCard>
      <template #header><p class="text-sm font-semibold text-gray-900 dark:text-white">AI Gateway (optional)</p></template>
      <div class="space-y-4">
        <p class="text-sm text-gray-500">
          Route every AI call above — Workers AI and any provider with its own key — through a
          <a href="https://developers.cloudflare.com/ai-gateway/" target="_blank" rel="noopener" class="underline">Cloudflare AI Gateway</a>
          for free response caching, request logging, and per-user spend visibility in the Cloudflare dashboard. Leave the gateway ID blank to skip it — every provider above works fine without one.
        </p>

        <UFormField label="Cloudflare account ID" hint="Also used by Cloudflare Images / Stream, if configured">
          <UInput v-model="cloudflare.accountId" placeholder="a1b2c3d4e5f6..." />
        </UFormField>

        <UFormField label="Gateway ID" hint="From Cloudflare dashboard → AI → AI Gateway">
          <UInput v-model="ai.gatewayId" placeholder="my-gateway" />
        </UFormField>

        <UFormField label="Gateway auth token" hint="Only needed for an authenticated gateway — leave blank for an unauthenticated one">
          <UInput v-model="ai.gatewayToken" type="password" placeholder="Cloudflare API token" />
        </UFormField>
      </div>
      <template #footer>
        <div class="flex items-center justify-end gap-3">
          <span v-if="testResult === 'ok'" class="text-sm text-green-600 flex items-center gap-1">
            <UIcon name="i-lucide-check-circle" /> Working
          </span>
          <span v-else-if="testResult === 'error'" class="text-sm text-red-500 flex items-center gap-1 max-w-md truncate" :title="testError">
            <UIcon name="i-lucide-x-circle" class="shrink-0" />
            <span class="truncate">Failed: {{ testError }}</span>
          </span>
          <UButton variant="outline" :loading="testing" @click="test">Test saved settings</UButton>
          <UButton :loading="isRunning('save')" @click="save">Save AI settings</UButton>
        </div>
      </template>
    </UCard>

    <UCard v-if="aiUsage">
      <template #header>
        <div class="flex flex-wrap items-baseline justify-between gap-2">
          <p class="text-sm font-semibold text-gray-900 dark:text-white">AI usage this month</p>
          <p class="text-xs text-gray-500">Calendar month (UTC)</p>
        </div>
      </template>
      <dl class="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <div>
          <dt class="text-xs text-gray-500">Total AI calls</dt>
          <dd class="mt-1 text-lg font-semibold tabular-nums text-gray-900 dark:text-white">{{ aiUsage.monthCalls.toLocaleString() }}</dd>
        </div>
        <div>
          <dt class="text-xs text-gray-500">Team AI credits</dt>
          <dd class="mt-1 text-lg font-semibold tabular-nums text-gray-900 dark:text-white">{{ aiUsage.monthCredits.toLocaleString() }}</dd>
        </div>
        <div>
          <dt class="text-xs text-gray-500">Visitor AI credits</dt>
          <dd class="mt-1 text-lg font-semibold tabular-nums text-gray-900 dark:text-white">{{ aiUsage.monthVisitorCredits.toLocaleString() }}</dd>
        </div>
        <div>
          <dt class="text-xs text-gray-500">Chatbot credits</dt>
          <dd class="mt-1 text-lg font-semibold tabular-nums text-gray-900 dark:text-white">{{ aiUsage.monthChatCredits.toLocaleString() }}</dd>
        </div>
      </dl>
    </UCard>

    <UAlert
      icon="i-lucide-shield"
      color="info"
      variant="soft"
      title="Security note"
      description="API keys are stored in your database with AES-GCM encryption at rest and are never exposed to the client."
    />
  </div>
</template>

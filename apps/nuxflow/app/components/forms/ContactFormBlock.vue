<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import { spacingToCss, type SpacingValue } from '@nuxflow/canvas'

const toast = useToast()

const props = withDefaults(defineProps<{
  title?: string
  description?: string
  submitLabel?: string
  requireConsent?: boolean
  consentLabel?: string
  privacyUrl?: string
  bgColor?: string
  textColor?: string
  padding?: SpacingValue
}>(), {
  title: 'Get in touch',
  description: 'Send us a message and we\'ll get back to you.',
  submitLabel: 'Send message',
  requireConsent: false,
  consentLabel: 'I agree to the processing of my details to answer this enquiry.',
  privacyUrl: '',
  bgColor: undefined,
  textColor: undefined,
  padding: undefined,
})

const form = reactive({
  name: '',
  email: '',
  subject: '',
  message: '',
  consent: false,
  turnstileToken: '',
})
const turnstileWidget = ref<{ reset: () => void } | null>(null)

const loading = ref(false)
const submitted = ref(false)

const { data: _siteData } = usePublicSite()
const turnstileSiteKey = computed(() => _siteData.value?.turnstileSiteKey ?? '')
const hasTurnstile = computed(() => Boolean(turnstileSiteKey.value))
const effectivePrivacyUrl = computed(() => props.privacyUrl || _siteData.value?.cookieBanner?.policyUrl || '')

const containerStyle = computed(() => {
  return {
    backgroundColor: props.bgColor || 'transparent',
    color: props.textColor || 'inherit',
    padding: spacingToCss(props.padding, '48px 24px'),
  }
})

async function submit() {
  if (props.requireConsent && !form.consent) {
    toast.add({ title: 'Please confirm the privacy consent checkbox first.', color: 'error' })
    return
  }
  loading.value = true
  try {
    await $fetch('/api/v1/contact/submit', {
      method: 'POST',
      body: {
        name: form.name,
        email: form.email,
        subject: form.subject || undefined,
        message: form.message,
        turnstileToken: form.turnstileToken || undefined,
      },
    })
    submitted.value = true
  } catch (e: unknown) {
    const msg = getErrorMessage(e, 'Could not send your message. Please try again.')
    toast.add({ title: msg, color: 'error' })
  } finally {
    loading.value = false
    // A token works once: the next attempt needs a fresh one.
    form.turnstileToken = ''
    turnstileWidget.value?.reset()
  }
}
</script>

<template>
  <section class="contact-form-block w-full" :style="containerStyle">
    <div class="max-w-lg mx-auto">
      <div v-if="title || description" class="text-center mb-8 space-y-2">
        <h2 v-if="title" class="text-3xl font-extrabold tracking-tight">{{ title }}</h2>
        <p v-if="description" class="text-base opacity-85 whitespace-pre-wrap">{{ description }}</p>
      </div>

      <div v-if="submitted" class="text-center py-12 space-y-3">
        <div class="inline-flex items-center justify-center w-12 h-12 rounded-full bg-green-100 dark:bg-green-900/30">
          <UIcon name="i-lucide-check" class="w-6 h-6 text-green-600 dark:text-green-400" />
        </div>
        <p class="font-semibold text-gray-900 dark:text-white">Message sent!</p>
        <p class="text-sm text-gray-500">We'll get back to you as soon as possible.</p>
        <UButton variant="ghost" size="sm" @click="submitted = false; Object.assign(form, { name: '', email: '', subject: '', message: '', turnstileToken: '' })">
          Send another
        </UButton>
      </div>

      <form v-else class="space-y-4" @submit.prevent="submit">
        <UFormField label="Name" required>
          <UInput v-model="form.name" placeholder="Your name" class="w-full" required />
        </UFormField>

        <UFormField label="Email" required>
          <UInput v-model="form.email" type="email" placeholder="your@email.com" class="w-full" required />
        </UFormField>

        <UFormField label="Subject">
          <UInput v-model="form.subject" placeholder="What's this about?" class="w-full" />
        </UFormField>

        <UFormField label="Message" required>
          <UTextarea v-model="form.message" placeholder="Your message…" :rows="5" class="w-full" required />
        </UFormField>

        <NuxtTurnstile v-if="hasTurnstile" ref="turnstileWidget" v-model="form.turnstileToken" :site-key="turnstileSiteKey" />

        <label v-if="requireConsent" class="flex items-start gap-2 text-xs cursor-pointer opacity-90">
          <input v-model="form.consent" type="checkbox" class="mt-0.5 rounded" required>
          <span>
            {{ consentLabel }}
            <NuxtLink v-if="effectivePrivacyUrl && !effectivePrivacyUrl.startsWith('https://')" :to="effectivePrivacyUrl" target="_blank" class="underline ml-1">Privacy policy</NuxtLink>
            <a v-else-if="effectivePrivacyUrl" :href="effectivePrivacyUrl" target="_blank" rel="noopener" class="underline ml-1">Privacy policy</a>
          </span>
        </label>

        <!-- Waits for the spam check: pressed while it still said "Verifying…", the send was refused as spam (QA GAP-014). -->
        <UButton type="submit" :loading="loading" :disabled="hasTurnstile && !form.turnstileToken" block>
          {{ hasTurnstile && !form.turnstileToken ? 'One moment…' : submitLabel }}
        </UButton>

        <p v-if="!requireConsent && effectivePrivacyUrl" class="text-xs opacity-70 text-center">
          See our
          <NuxtLink v-if="!effectivePrivacyUrl.startsWith('https://')" :to="effectivePrivacyUrl" class="underline">privacy policy</NuxtLink>
          <a v-else :href="effectivePrivacyUrl" target="_blank" rel="noopener" class="underline">privacy policy</a>
          for how we handle your message.
        </p>
      </form>
    </div>
  </section>
</template>

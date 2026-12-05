<script setup lang="ts">
import { roleWithArticle } from '@nuxflow/db/roles'
import type { InvitationLinkResult } from '#shared/lib/team-types'

// The "decline this invitation" link from an invitation email. Declining takes a button
// press (a POST), not just opening the link: mail scanners open every link in an email.
useSeoMeta({ title: 'Your invitation', robots: 'noindex,nofollow' })

const route = useRoute()
const id = computed(() => (typeof route.query.id === 'string' ? route.query.id : ''))
const token = computed(() => (typeof route.query.token === 'string' ? route.query.token : ''))

const details = ref<InvitationLinkResult | null>(null)
const done = ref<InvitationLinkResult | null>(null)
const loading = ref(false)
const error = ref('')

onMounted(async () => {
  if (!id.value || !token.value) return
  details.value = await $fetch<InvitationLinkResult>('/_nuxflow/invitation', {
    method: 'POST',
    body: { action: 'check', id: id.value, token: token.value },
  }).catch((e: unknown) => {
    error.value = getErrorMessage(e, 'This link is not valid.')
    return null
  })
})

async function decline() {
  error.value = ''
  loading.value = true
  try {
    done.value = await $fetch<InvitationLinkResult>('/_nuxflow/invitation', {
      method: 'POST',
      body: { action: 'decline', id: id.value, token: token.value },
    })
  }
  catch (e: unknown) {
    error.value = getErrorMessage(e, 'This link is not valid.')
  }
  finally {
    loading.value = false
  }
}
</script>

<template>
  <div class="max-w-md mx-auto px-4 py-20 text-center space-y-4">
    <template v-if="!id || !token">
      <h1 class="text-2xl font-bold">Link incomplete</h1>
      <p class="opacity-80">This link is missing part of its address. Try copying the whole link from the email.</p>
    </template>
    <template v-else-if="done?.status === 'declined'">
      <UIcon name="i-lucide-circle-check" class="w-12 h-12 mx-auto text-green-600 dark:text-green-400" />
      <h1 class="text-2xl font-bold">Invitation declined</h1>
      <p class="opacity-80">You won't be added to {{ done.siteName }}. We've let them know.</p>
    </template>
    <template v-else-if="details?.status === 'gone' || done?.status === 'gone'">
      <UIcon name="i-lucide-mail-x" class="w-12 h-12 mx-auto text-gray-400" />
      <h1 class="text-2xl font-bold">This invitation is closed</h1>
      <p class="opacity-80">It has already been accepted, declined or withdrawn, or it has run out. There's nothing more to do.</p>
    </template>
    <template v-else-if="details?.status === 'open'">
      <UIcon name="i-lucide-mail-question" class="w-12 h-12 mx-auto text-primary-500" />
      <h1 class="text-2xl font-bold">Decline this invitation?</h1>
      <p class="opacity-80">You were invited to join {{ details.siteName }} as {{ roleWithArticle(details.role) }}. If you decline, nothing is added to your account and whoever invited you is told.</p>
      <UButton size="lg" color="error" variant="soft" :loading="loading" @click="decline">Yes, decline the invitation</UButton>
      <p class="text-sm opacity-70">Changed your mind? Use the "Accept invitation" button in the email instead.</p>
    </template>
    <template v-else-if="!error">
      <UIcon name="i-lucide-loader-circle" class="w-8 h-8 mx-auto animate-spin opacity-60" />
    </template>
    <p v-if="error" class="text-sm text-red-600 dark:text-red-400" role="alert">{{ error }}</p>
  </div>
</template>

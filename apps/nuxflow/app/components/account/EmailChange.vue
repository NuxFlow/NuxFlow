<script setup lang="ts">
// Changing the account's email address. Better Auth sends a confirmation link to the new
// address and changes it only when that's clicked; the current address is told about the
// request straight away (security-alerts.ts), so a stolen session can't quietly move the
// account somewhere else. Accounts are shared by every site, so this changes it everywhere.

const authClient = useAuthClient()
const { user } = useUserSession()
const { run, isRunning } = useAdminAction()
const newEmail = ref('')
const sentTo = ref('')

const valid = computed(() => /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(newEmail.value.trim()) && newEmail.value.trim().toLowerCase() !== user.value?.email?.toLowerCase())

async function change() {
  const email = newEmail.value.trim().toLowerCase()
  await run(async () => {
    throwIfAuthError(await authClient.changeEmail({ newEmail: email, callbackURL: '/account' }))
    sentTo.value = email
    newEmail.value = ''
  }, { errorTitle: "Couldn't start the email change", key: 'email' })
}
</script>

<template>
  <UCard>
    <template #header>
      <p class="text-sm font-semibold text-gray-900 dark:text-white">Email address</p>
      <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">Your sign-in address, the same on every site you use. Now: <strong>{{ user?.email }}</strong></p>
    </template>
    <UAlert
      v-if="sentTo"
      icon="i-lucide-mail-check"
      color="success"
      variant="soft"
      class="mb-4"
      title="Check your new inbox"
      :description="`If ${sentTo} isn't already used by another account, we've sent it a link. Your address changes when you click it. We've also told your current address.`"
    />
    <div class="flex flex-wrap items-end gap-3">
      <UFormField label="New email address" class="flex-1 min-w-56">
        <UInput v-model="newEmail" type="email" autocomplete="email" class="w-full" placeholder="you@example.com" />
      </UFormField>
      <UButton :disabled="!valid" :loading="isRunning('email')" @click="change">Change email</UButton>
    </div>
  </UCard>
</template>

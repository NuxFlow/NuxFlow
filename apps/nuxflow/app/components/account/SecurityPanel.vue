<script setup lang="ts">
// Password change, passkeys and linked sign-in methods — the account's own sign-in
// settings. Only ever rendered where the Better Auth session lives: the accounts origin
// under central sign-in, or the site itself on a single-site install (see useAccounts).
const security = ref({ currentPassword: '', newPassword: '', confirmPassword: '' })

const { signOutAndLeave } = useUserSession()
const { loading: changingPassword, run: runChangePassword, toast } = useAdminAction()
const passwordChangedSuccess = ref(false)
const redirectCountdown = ref(3)

async function changePassword() {
  if (!security.value.currentPassword || !security.value.newPassword) {
    toast.add({ title: 'Please fill in all password fields', color: 'error' })
    return
  }
  if (security.value.newPassword !== security.value.confirmPassword) {
    toast.add({ title: 'New passwords do not match', color: 'error' })
    return
  }
  if (security.value.newPassword.length < 8) {
    toast.add({ title: 'Password must be at least 8 characters long', color: 'error' })
    return
  }

  await runChangePassword(async () => {
    await $fetch<Record<string, unknown>>('/api/auth/change-password', {
      method: 'POST',
      body: {
        currentPassword: security.value.currentPassword,
        newPassword: security.value.newPassword,
        revokeOtherSessions: true,
      },
    })

    // Clear fields
    security.value.currentPassword = ''
    security.value.newPassword = ''
    security.value.confirmPassword = ''

    // Set success state
    passwordChangedSuccess.value = true

    // Set a countdown to sign out and log back in
    const interval = setInterval(() => {
      redirectCountdown.value--
      if (redirectCountdown.value <= 0) {
        clearInterval(interval)
        signOutAndLeave()
      }
    }, 1000)
  }, { successTitle: 'Password updated', errorTitle: "Couldn't update password" })
}
</script>

<template>
  <UAlert
    v-if="passwordChangedSuccess"
    icon="i-lucide-circle-check"
    color="success"
    variant="soft"
    title="Password updated successfully!"
    :description="`Your password has been changed. Logging you out in ${redirectCountdown} seconds to re-authenticate with your new password...`"
    class="mb-4"
  />

  <UCard>
    <template #header>
      <p class="text-sm font-semibold text-gray-900 dark:text-white">Change password</p>
    </template>
    <div class="space-y-4">
      <p class="text-sm text-gray-500 dark:text-gray-400">
        Update your account password securely. Once changed, you will be signed out of any other active browser sessions.
      </p>

      <UFormField label="Current password" required>
        <UInput v-model="security.currentPassword" type="password" placeholder="••••••••" class="w-full" :disabled="passwordChangedSuccess" />
      </UFormField>

      <UFormField label="New password" required hint="Must be at least 8 characters">
        <UInput v-model="security.newPassword" type="password" placeholder="••••••••" class="w-full" :disabled="passwordChangedSuccess" />
      </UFormField>

      <UFormField label="Confirm new password" required>
        <UInput v-model="security.confirmPassword" type="password" placeholder="••••••••" class="w-full" :disabled="passwordChangedSuccess" />
      </UFormField>
    </div>
    <template #footer>
      <div class="flex justify-end">
        <UButton
          :loading="changingPassword"
          :disabled="passwordChangedSuccess || !security.currentPassword || !security.newPassword || security.newPassword !== security.confirmPassword"
          @click="changePassword"
        >
          Update password
        </UButton>
      </div>
    </template>
  </UCard>

  <ClientOnly>
    <div class="mt-6">
      <AccountEmailChange />
    </div>
    <div class="mt-6">
      <AccountTwoFactor />
    </div>
    <div class="mt-6">
      <AccountSessions />
    </div>
    <div class="mt-6">
      <AdminPasskeyManager />
    </div>
    <div class="mt-6">
      <AdminLinkedAccountsManager />
    </div>
  </ClientOnly>
</template>

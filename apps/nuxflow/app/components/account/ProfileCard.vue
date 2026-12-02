<script setup lang="ts">
// Your own profile, the same on every site (accounts are global): name, photo, a short bio
// and a website, shown with the posts you write. The email address is your sign-in, so it
// isn't edited here.

interface Profile { name: string; email: string; emailVerified?: boolean; image: string | null; phone: string | null; bio: string | null; website: string | null }

const { data, refresh } = await useFetch<{ profile: Profile }>('/api/v1/account', { server: false, key: 'account-profile' })
const { fetchSession } = useUserSession()
const { run, isRunning } = useAdminAction()
const { onSiteDomain, isAccountsHost, accountsLink } = useAccounts()
// The media library belongs to a site: on the accounts origin a photo is a link, and
// /api/v1/users/me does not exist on the accounts host.
const siteRole = isAccountsHost ? null : useSiteRole()
const canPickMedia = computed(() => !isAccountsHost && !onSiteDomain && Boolean(siteRole?.can('author')))

const verificationSent = ref(false)
async function resendVerification() {
  if (!profile.value?.email) return
  await run(async () => {
    await $fetch('/api/v1/account/resend-verification', { method: 'POST' })
    verificationSent.value = true
  }, { successTitle: 'Verification email sent', errorTitle: "Couldn't send verification email", key: 'verify' })
}

const editing = ref(false)
const form = reactive({ name: '', image: '', phone: '', bio: '', website: '' })
function startEditing() {
  const p = data.value?.profile
  Object.assign(form, { name: p?.name ?? '', image: p?.image ?? '', phone: p?.phone ?? '', bio: p?.bio ?? '', website: p?.website ?? '' })
  editing.value = true
}

async function save() {
  await run(async () => {
    await $fetch<{ success: boolean }>('/api/v1/account', { method: 'PATCH', body: { ...form } })
    await Promise.all([refresh(), fetchSession()])
    editing.value = false
  }, { successTitle: 'Profile saved', errorTitle: "Couldn't save your profile", key: 'save' })
}

const showPicker = ref(false)
function onPicked(file: { url: string }) {
  form.image = file.url
  showPicker.value = false
}
const profile = computed(() => data.value?.profile ?? null)
</script>

<template>
  <UCard>
    <template #header>
      <div class="flex items-center justify-between">
        <p class="text-sm font-semibold text-gray-900 dark:text-white">Profile</p>
        <UButton v-if="!editing && profile && !onSiteDomain" size="xs" variant="ghost" icon="i-lucide-pencil" @click="startEditing">Edit</UButton>
        <UButton v-else-if="profile && onSiteDomain" size="xs" variant="ghost" icon="i-lucide-external-link" :to="accountsLink('/account')" external>Edit on account page</UButton>
      </div>
    </template>

    <div v-if="!editing" class="flex items-center gap-4">
      <UAvatar :src="profile?.image ?? undefined" :alt="profile?.name ?? 'You'" size="lg" />
      <div class="min-w-0 space-y-1">
        <p class="font-medium text-gray-900 dark:text-white">{{ profile?.name }}</p>
        <div class="flex flex-wrap items-center gap-2">
          <p class="text-sm text-gray-500 dark:text-gray-400">{{ profile?.email }}</p>
          <UBadge
            v-if="profile && profile.emailVerified !== undefined"
            :color="profile.emailVerified ? 'success' : 'warning'"
            variant="soft"
            size="xs"
            :icon="profile.emailVerified ? 'i-lucide-badge-check' : 'i-lucide-mail-warning'"
          >
            {{ profile.emailVerified ? 'Verified' : 'Unverified' }}
          </UBadge>
        </div>
        <div v-if="profile && profile.emailVerified === false" class="pt-0.5">
          <UButton
            v-if="onSiteDomain"
            size="xs"
            variant="soft"
            color="warning"
            icon="i-lucide-mail"
            :to="accountsLink('/account')"
            external
          >
            Verify on your account page
          </UButton>
          <UButton
            v-else
            size="xs"
            variant="soft"
            color="warning"
            icon="i-lucide-mail"
            :loading="isRunning('verify')"
            :disabled="verificationSent"
            @click="resendVerification"
          >
            {{ verificationSent ? 'Verification email sent' : 'Resend verification email' }}
          </UButton>
        </div>
        <p v-if="profile?.bio" class="text-sm text-gray-600 dark:text-gray-300 mt-1 line-clamp-2">{{ profile.bio }}</p>
      </div>
    </div>

    <form v-else class="space-y-4" @submit.prevent="save">
      <UFormField label="Name" required>
        <UInput v-model="form.name" class="w-full" maxlength="100" autocomplete="name" />
      </UFormField>
      <UFormField label="Photo" description="A square picture works best.">
        <div class="flex items-center gap-3">
          <UAvatar :src="form.image || undefined" :alt="form.name" size="lg" />
          <UButton v-if="canPickMedia" size="sm" variant="outline" icon="i-lucide-image" @click="showPicker = true">Choose from media</UButton>
          <UButton v-if="form.image" size="sm" variant="ghost" color="neutral" @click="form.image = ''">Remove</UButton>
        </div>
        <UInput v-if="!canPickMedia" v-model="form.image" class="w-full mt-2" placeholder="https://…/photo.jpg" aria-label="Photo address" />
      </UFormField>
      <UFormField label="Phone">
        <UInput v-model="form.phone" class="w-full" maxlength="40" autocomplete="tel" type="tel" />
      </UFormField>
      <UFormField label="Bio" description="A sentence or two, shown with your posts.">
        <UTextarea v-model="form.bio" :rows="3" class="w-full" maxlength="500" />
      </UFormField>
      <UFormField label="Website">
        <UInput v-model="form.website" class="w-full" placeholder="https://example.com" type="url" />
      </UFormField>
      <p class="text-xs text-gray-400">
        To change your email address, use the Email address section below.
        <template v-if="onSiteDomain"> These details are the same on every site you use.</template>
      </p>
      <div class="flex justify-end gap-2">
        <UButton variant="ghost" color="neutral" @click="editing = false">Cancel</UButton>
        <UButton type="submit" :loading="isRunning('save')" :disabled="!form.name.trim()">Save</UButton>
      </div>
    </form>

    <UModal v-if="canPickMedia" v-model:open="showPicker" title="Choose a photo">
      <template #body>
        <EditorMediaPicker @select="onPicked" />
      </template>
    </UModal>
  </UCard>
</template>

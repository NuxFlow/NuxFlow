<script setup lang="ts">
// "Leave this site" on My account: takes your own role away (DELETE /api/v1/users/<you>
// ?leave=1, server/utils/leave-site.ts). The last admin picks someone on the team to hand
// the site over to first.
import { ROLE_LABELS, isTeamRole, type Role } from '@nuxflow/db/roles'
import type { SiteUsersResponse } from '#shared/lib/team-types'

const { user } = useUserSession()
const { run, isRunning } = useAdminAction()

const { data: me } = await useFetch<{ role: Role | null }>('/api/v1/users/me', {
  headers: useRequestHeaders(['cookie']),
})
const role = computed(() => me.value?.role ?? null)
// A super admin is removed by another super admin, not by leaving.
const canLeave = computed(() => Boolean(user.value && role.value && role.value !== 'super_admin'))

const open = ref(false)
const successor = ref<string | undefined>()
const team = ref<{ label: string; value: string }[]>([])
const adminCount = ref(0)
const needsHandOver = computed(() => role.value === 'admin' && adminCount.value <= 1)

async function openDialog() {
  successor.value = undefined
  if (role.value === 'admin') {
    const res = await run(() => $fetch<SiteUsersResponse>('/api/v1/users'), { errorTitle: "Couldn't load your team", key: 'team' })
    if (!res) return
    adminCount.value = res.users.filter(u => !u.pending && (u.role === 'admin' || u.role === 'super_admin')).length
    team.value = res.users
      .filter(u => u.id !== user.value?.id && !u.pending && isTeamRole(u.role) && u.role !== 'admin' && u.role !== 'super_admin')
      .map(u => ({ label: `${u.name} (${ROLE_LABELS[u.role]})`, value: u.id }))
  }
  open.value = true
}

async function leave() {
  const url: string = `/api/v1/users/${user.value!.id}`
  const done = await run(() => $fetch<{ left: true }>(url, {
    method: 'DELETE',
    query: { leave: '1', ...(needsHandOver.value && successor.value ? { handOverTo: successor.value } : {}) },
  }), { errorTitle: "Couldn't leave the site", key: 'leave' })
  if (!done) return
  open.value = false
  // A full load, so nothing keeps showing what this site's role allowed.
  window.location.href = '/'
}
</script>

<template>
  <UCard v-if="canLeave">
    <template #header>
      <p class="text-sm font-semibold text-gray-900 dark:text-white">Leave this site</p>
    </template>
    <div class="flex items-center justify-between gap-4">
      <p class="text-xs text-gray-400">
        Remove yourself from this site. Your account stays, along with any other sites you use.
      </p>
      <UButton variant="outline" color="error" size="sm" :loading="isRunning('team')" @click="openDialog">Leave</UButton>
    </div>

    <UModal v-model:open="open" title="Leave this site?">
      <template #body>
        <div class="space-y-4">
          <p class="text-sm text-gray-600 dark:text-gray-400">
            You'll stop being {{ role === 'member' ? 'a member' : `on the team (${ROLE_LABELS[role!]})` }} here.
            <template v-if="isTeamRole(role)">Anything you wrote stays on the site.</template>
            To come back, you'd need to be invited again<template v-if="role === 'member'"> or join again</template>.
          </p>
          <template v-if="needsHandOver">
            <UAlert
              color="warning"
              variant="soft"
              icon="i-lucide-triangle-alert"
              title="You're the only admin"
              description="Someone has to look after the site. Choose who becomes its admin when you leave."
            />
            <UFormField v-if="team.length" label="Hand the site over to">
              <USelect v-model="successor" :items="team" placeholder="Choose someone" class="w-full" />
            </UFormField>
            <p v-else class="text-sm text-gray-600 dark:text-gray-400">
              There's nobody else on the team who has accepted their invitation yet. Invite someone from Admin → Users first.
            </p>
          </template>
          <div class="flex justify-end gap-2">
            <UButton variant="ghost" @click="open = false">Stay</UButton>
            <UButton
              color="error"
              :disabled="needsHandOver && !successor"
              :loading="isRunning('leave')"
              @click="leave"
            >
              {{ needsHandOver ? 'Hand over and leave' : 'Leave site' }}
            </UButton>
          </div>
        </div>
      </template>
    </UModal>
  </UCard>
</template>

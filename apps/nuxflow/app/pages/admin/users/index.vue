<script setup lang="ts">
import { ASSIGNABLE_ROLES, ROLES, ROLE_DESCRIPTIONS, ROLE_LABELS, roleWithArticle, type AssignableRole, type Role } from '@nuxflow/db/roles'
import { BULK_INVITE_MAX, INVITATION_TTL_DAYS, parseEmailList, type BulkInviteResult, type EmailDeliveryOutcome, type SiteUser, type SiteUsersResponse } from '#shared/lib/team-types'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Users' })

const { data, refresh } = await useFetch<SiteUsersResponse>('/api/v1/users')
const allUsers = computed(() => data.value?.users ?? [])

// Team (people who work on the site) and members (visitors who signed up) are listed apart.
const show = ref<'team' | 'members' | 'all'>('team')
const search = ref('')
const roleFilter = ref<Role | 'any'>('any')
type StatusFilter = 'any' | 'active' | 'invited' | 'expired' | 'inactive'
const statusFilter = ref<StatusFilter>('any')
const counts = computed(() => ({
  team: allUsers.value.filter(u => u.role !== 'member').length,
  members: allUsers.value.filter(u => u.role === 'member').length,
}))
// Not seen on the site for this long counts as inactive (the "Not active lately" filter).
const INACTIVE_DAYS = 90
function matchesStatus(u: SiteUser, status: StatusFilter): boolean {
  switch (status) {
    case 'any': return true
    case 'active': return !u.pending
    case 'invited': return u.pending || !!u.invitation
    case 'expired': return !!u.invitationExpired || !!u.invitation?.expired
    case 'inactive': return !u.pending && (!u.lastActiveAt || Date.now() - new Date(u.lastActiveAt).getTime() > INACTIVE_DAYS * 86_400_000)
  }
}
const users = computed(() => {
  const q = search.value.trim().toLowerCase()
  return allUsers.value
    .filter(u => show.value === 'all' || (show.value === 'members') === (u.role === 'member'))
    .filter(u => roleFilter.value === 'any' || u.role === roleFilter.value || u.invitation?.role === roleFilter.value)
    .filter(u => matchesStatus(u, statusFilter.value))
    .filter(u => !q || u.name.toLowerCase().includes(q) || u.email.toLowerCase().includes(q))
})
const roleFilterOptions = computed(() => [{ label: 'Any role', value: 'any' }, ...ROLES.map(value => ({ label: ROLE_LABELS[value], value }))])
const statusFilterOptions = [
  { label: 'Any status', value: 'any' },
  { label: 'Active', value: 'active' },
  { label: 'Invited', value: 'invited' },
  { label: 'Invitation expired', value: 'expired' },
  { label: `Not active in ${INACTIVE_DAYS} days`, value: 'inactive' },
]
const filtered = computed(() => roleFilter.value !== 'any' || statusFilter.value !== 'any' || !!search.value.trim())
function clearFilters() {
  roleFilter.value = 'any'
  statusFilter.value = 'any'
  search.value = ''
}
const showOptions = computed(() => [
  { label: `Team (${counts.value.team})`, value: 'team' },
  { label: `Members (${counts.value.members})`, value: 'members' },
  { label: 'Everyone', value: 'all' },
])

const { user: currentUser } = useUserSession()
const access = await fetchAdminAccess()
const isSuperAdmin = computed(() => access?.isSuperAdmin ?? false)

const showInvite = ref(false)
const inviteMode = ref<'one' | 'several'>('one')
const inviteModeOptions = [{ label: 'One person', value: 'one' }, { label: 'Several people', value: 'several' }]
const inviteForm = reactive({ name: '', email: '', emails: '', role: 'viewer' as Role })
const bulkEmails = computed(() => parseEmailList(inviteForm.emails))
const canSendInvite = computed(() => inviteMode.value === 'one'
  ? !!inviteForm.name && !!inviteForm.email
  : bulkEmails.value.length > 0 && bulkEmails.value.length <= BULK_INVITE_MAX)

const roleOptions: { label: string; value: Role; description: string }[] = ASSIGNABLE_ROLES.map(value => ({ label: ROLE_LABELS[value], value, description: ROLE_DESCRIPTIONS[value] }))
// The roles help popover, most access first.
const roleHelp = ASSIGNABLE_ROLES.map(role => ({ role, label: ROLE_LABELS[role], description: ROLE_DESCRIPTIONS[role] }))

// Admin can invite and remove people (other admins included) and change every setting:
// worth a second look before giving it out.
function confirmAdmin(who: string) {
  return confirm({
    title: `Make ${who} an admin?`,
    description: `${ROLE_DESCRIPTIONS.admin} They could also remove you. Choose Editor if they only need to manage content.`,
    confirmLabel: 'Yes, make them an admin',
  })
}
// A super admin's row shows its role read-only; it's never something to pick from the list.
const superAdminOptions: { label: string; value: Role }[] = [{ label: ROLE_LABELS.super_admin, value: 'super_admin' }]

// Set when an invite/resend succeeded but its email didn't go out (e.g. the sending domain
// isn't onboarded yet) — the invitation or role is still saved, so this is a warning.
const emailWarning = ref<{ title: string; description: string } | null>(null)
const { run, isRunning, toast } = useAdminAction()
// `invitation`: they have to accept from the emailed link. `added`: they already had an
// account, got the role straight away and were just told.
type EmailKind = 'invitation' | 'added'
function noteEmailDelivery(email: string, delivery: EmailDeliveryOutcome | undefined, kind: EmailKind = 'invitation') {
  emailWarning.value = delivery && !delivery.sent
    ? {
        title: kind === 'added' ? 'User added, but no email was sent' : 'Invitation saved, but no email was sent',
        description: `The email to ${email} wasn't sent. ${delivery.reason}`,
      }
    : null
  if (!delivery?.sent) return
  toast.add(kind === 'added'
    ? { title: 'User added', description: `${email} already had an account, so they can sign in now. We've emailed them to say so.`, color: 'success', icon: 'i-lucide-user-check' }
    : { title: 'Invitation sent', description: `The link we sent to ${email} works for ${INVITATION_TTL_DAYS} days.`, color: 'success', icon: 'i-lucide-mail-check' })
}
const { confirm } = useConfirm()

async function removeUser(user: SiteUser) {
  // Someone with no role yet is only an invitation: removing them withdraws it.
  const onlyInvited = user.pending && !!user.invitationExpiresAt
  const ok = await confirm(onlyInvited
    ? {
        title: 'Withdraw this invitation?',
        description: `The link sent to ${user.email} will stop working.`,
        confirmLabel: 'Withdraw',
      }
    : {
        title: 'Remove this user?',
        description: 'They will lose access to this site immediately.',
        confirmLabel: 'Remove',
      })
  if (!ok) return
  await run(async () => {
    await $fetch<Record<string, unknown>>(`/api/v1/users/${user.id}`, { method: 'DELETE' })
    await refresh()
  }, { successTitle: onlyInvited ? 'Invitation withdrawn' : 'User removed', errorTitle: "Couldn't remove user", key: `remove:${user.id}` })
}

// A member invited to the team: withdraw the invitation, keep them as a member.
async function withdrawInvitation(user: SiteUser) {
  const ok = await confirm({
    title: 'Withdraw this invitation?',
    description: `${user.name} stays ${roleWithArticle(user.role)}; the link we sent them will stop working.`,
    confirmLabel: 'Withdraw',
  })
  if (!ok) return
  await run(async () => {
    const url: string = `/api/v1/users/${user.id}?invitation=1`
    await $fetch<Record<string, unknown>>(url, { method: 'DELETE' })
    await refresh()
  }, { successTitle: 'Invitation withdrawn', errorTitle: "Couldn't withdraw the invitation", key: `withdraw:${user.id}` })
}

async function resendInvite(userId: string) {
  const res = await run(
    () => $fetch<{ emailDelivery?: EmailDeliveryOutcome }>(`/api/v1/users/${userId}/resend-invite`, { method: 'POST' }),
    { errorTitle: "Couldn't resend invite", key: `resend:${userId}` },
  )
  if (res) noteEmailDelivery(users.value.find(u => u.id === userId)?.email ?? 'this user', res.emailDelivery)
}

async function setSuperAdmin(userId: string, grant: boolean) {
  const ok = await confirm(grant
    ? {
        title: 'Grant super admin access?',
        description: 'This user will be able to manage every site in this NuxFlow instance.',
        confirmLabel: 'Grant access',
      }
    : {
        title: 'Revoke super admin access?',
        description: 'This user will be downgraded to admin on this site.',
        confirmLabel: 'Revoke access',
      })
  if (!ok) return
  await run(async () => {
    await $fetch<Record<string, unknown>>(`/api/v1/users/${userId}/super-admin`, { method: grant ? 'POST' : 'DELETE' })
    await refresh()
  }, {
    successTitle: grant ? 'Super admin granted' : 'Super admin revoked',
    errorTitle: grant ? "Couldn't grant super admin" : "Couldn't revoke super admin",
    key: `super-admin:${userId}`,
  })
}

function resetInviteForm() {
  Object.assign(inviteForm, { name: '', email: '', emails: '', role: 'viewer' })
}

async function invite() {
  if (inviteMode.value === 'several') return inviteSeveral()
  if (inviteForm.role === 'admin' && !(await confirmAdmin(inviteForm.name || inviteForm.email))) return
  const res = await run(
    () => $fetch<{ emailDelivery?: EmailDeliveryOutcome; emailKind?: EmailKind }>('/api/v1/users', {
      method: 'POST',
      body: { name: inviteForm.name, email: inviteForm.email, role: inviteForm.role },
    }),
    { errorTitle: "Couldn't invite user", key: 'invite' },
  )
  if (!res) return
  noteEmailDelivery(inviteForm.email, res.emailDelivery, res.emailKind)
  showInvite.value = false
  resetInviteForm()
  await refresh()
}

// The outcome of a bulk invite that needs a look: addresses that failed, were already
// here, or whose email didn't go out. Shown under the table until closed.
const bulkProblems = ref<string[]>([])

async function inviteSeveral() {
  const emails = bulkEmails.value
  if (inviteForm.role === 'admin' && !(await confirmAdmin(`${emails.length} people`))) return
  const res = await run(
    () => $fetch<{ results: BulkInviteResult[] }>('/api/v1/users', { method: 'POST', body: { emails, role: inviteForm.role } }),
    { errorTitle: "Couldn't send the invitations", key: 'invite' },
  )
  if (!res) return
  const sent = res.results.filter(r => (r.outcome === 'invited' || r.outcome === 'added') && r.emailDelivery?.sent !== false)
  bulkProblems.value = res.results.flatMap((r) => {
    if (r.outcome === 'already') return [`${r.email} is already on this site.`]
    if (r.outcome === 'failed') return [`${r.email}: ${r.message ?? 'couldn\'t be invited.'}`]
    if (r.emailDelivery && !r.emailDelivery.sent) return [`${r.email} was ${r.outcome === 'added' ? 'added' : 'invited'}, but the email wasn't sent. ${r.emailDelivery.reason}`]
    return []
  })
  if (sent.length) {
    toast.add({
      title: `${sent.length} ${sent.length === 1 ? 'person' : 'people'} invited`,
      description: `Invitation links work for ${INVITATION_TTL_DAYS} days.${bulkProblems.value.length ? ' Some addresses need a look: see below the list.' : ''}`,
      color: 'success',
      icon: 'i-lucide-mail-check',
    })
  }
  showInvite.value = false
  resetInviteForm()
  await refresh()
}

async function updateRole(user: SiteUser, role: AssignableRole) {
  const userId = user.id
  if (role === 'admin' && user.role !== 'admin' && !(await confirmAdmin(user.name))) {
    await refresh() // puts the dropdown back
    return
  }
  await run(async () => {
    await $fetch<Record<string, unknown>>(`/api/v1/users/${userId}`, { method: 'PATCH', body: { role } })
    await refresh()
  }, { successTitle: 'Role updated', errorTitle: "Couldn't change role", key: `role:${userId}` })
}

async function resetTwoFactor(userId: string) {
  const ok = await confirm({
    title: 'Reset two-step sign-in?',
    description: 'This turns off two-step sign-in and clears their backup codes so they can sign in with their password again.',
    confirmLabel: 'Reset two-step sign-in',
  })
  if (!ok) return
  await run(async () => {
    await $fetch<Record<string, unknown>>(`/api/v1/users/${userId}/reset-two-factor`, { method: 'POST' })
    await refresh()
  }, { successTitle: 'Two-step sign-in reset', errorTitle: "Couldn't reset two-step sign-in", key: `reset-2fa:${userId}` })
}

const columns = [
  // Name and email share a column, and so do the two dates, so the table fits a desktop
  // screen with its buttons in view (QA GAP-002).
  { accessorKey: 'name', header: 'Person' },
  { accessorKey: 'role', header: 'Role' },
  { id: 'status', header: 'Status' },
  { id: 'security', header: 'Security' },
  { accessorKey: 'lastActiveAt', header: 'Last active' },
  { id: 'actions', header: actionsHeader },
]
const emptyText = computed(() => show.value === 'members'
  ? 'No members yet. People who sign up on the site, or join a membership, show here.'
  : 'Nobody here yet.')
</script>

<template>
  <AdminPage title="Users" width="wide">
    <template #actions>
      <UPopover>
        <UButton icon="i-lucide-circle-help" variant="ghost" color="neutral">What can each role do?</UButton>
        <template #content>
          <dl class="p-4 space-y-3 max-w-sm text-sm">
            <div v-for="r in roleHelp" :key="r.role">
              <dt class="font-medium text-gray-900 dark:text-white">{{ r.label }}</dt>
              <dd class="text-gray-500 dark:text-gray-400">{{ r.description }}</dd>
            </div>
          </dl>
        </template>
      </UPopover>
      <UButton icon="i-lucide-user-plus" @click="showInvite = true">Invite people</UButton>
    </template>

    <UCard>
      <div class="flex flex-wrap items-center gap-2 pb-3">
        <UTabs v-model="show" :items="showOptions" :content="false" size="sm" />
        <div class="flex flex-wrap items-center gap-2 w-full sm:w-auto sm:ml-auto">
          <USelect v-model="roleFilter" :items="roleFilterOptions" size="sm" class="min-w-32" aria-label="Filter by role" />
          <USelect v-model="statusFilter" :items="statusFilterOptions" size="sm" class="min-w-40" aria-label="Filter by status" />
          <UInput v-model="search" icon="i-lucide-search" placeholder="Search by name or email" size="sm" class="w-full sm:w-64" aria-label="Search people" />
        </div>
      </div>
      <div v-if="filtered && users.length === 0" class="py-8 text-center text-sm text-gray-500 dark:text-gray-400">
        Nobody matches these filters.
        <UButton variant="link" size="sm" @click="clearFilters">Clear filters</UButton>
      </div>
      <UTable v-if="!filtered || users.length > 0" :data="users" :columns="columns" :empty="emptyText">
        <template #name-cell="{ row }">
          <div class="flex items-center gap-3 min-w-0">
            <UAvatar :src="row.original.image || undefined" :alt="row.original.name" size="sm" />
            <div class="min-w-0">
              <p class="font-medium text-gray-900 dark:text-white truncate">{{ row.original.name }}</p>
              <p class="text-sm text-gray-500 dark:text-gray-400 truncate">{{ row.original.email }}</p>
            </div>
          </div>
        </template>

        <template #role-cell="{ row }">
          <USelect
            :model-value="row.original.role"
            :items="row.original.role === 'super_admin' ? superAdminOptions : roleOptions"
            size="xs"
            class="min-w-28"
            :disabled="row.original.role === 'super_admin' || row.original.id === currentUser?.id || isRunning(`role:${row.original.id}`)"
            :title="row.original.id === currentUser?.id ? 'You cannot change your own role' : undefined"
            @update:model-value="(val) => updateRole(row.original, val as AssignableRole)"
          />
        </template>

        <template #status-cell="{ row }">
          <div v-if="row.original.pending" class="flex flex-col gap-0.5">
            <UBadge v-if="row.original.invitationExpired" color="error" variant="subtle" size="sm" icon="i-lucide-mail-x" class="w-fit">Invitation expired</UBadge>
            <UBadge v-else color="warning" variant="subtle" size="sm" icon="i-lucide-mail" class="w-fit">Invited</UBadge>
            <span class="text-xs text-gray-400">
              {{ row.original.invitationExpired
                ? 'Resend it to give them a fresh link'
                : row.original.invitationExpiresAt
                  ? `Invitation open until ${formatLocalDate(row.original.invitationExpiresAt)}`
                  : "Hasn't accepted yet" }}
            </span>
          </div>
          <div v-else class="flex flex-col gap-0.5">
            <UBadge color="success" variant="subtle" size="sm" icon="i-lucide-check" class="w-fit">Active</UBadge>
            <template v-if="row.original.invitation">
              <UBadge :color="row.original.invitation.expired ? 'error' : 'warning'" variant="subtle" size="sm" icon="i-lucide-mail" class="w-fit">
                Invited as {{ ROLE_LABELS[row.original.invitation.role] }}
              </UBadge>
              <span class="text-xs text-gray-400">
                {{ row.original.invitation.expired ? 'Expired: resend it to give them a fresh link' : `Open until ${formatLocalDate(row.original.invitation.expiresAt)}` }}
              </span>
            </template>
          </div>
        </template>

        <template #lastActiveAt-cell="{ row }">
          <span class="text-sm text-gray-400">{{ row.original.pending ? '—' : row.original.lastActiveAt ? formatLocalDate(row.original.lastActiveAt) : 'Not yet recorded' }}</span>
          <span class="block text-xs text-gray-400">Added {{ formatLocalDate(row.original.addedAt) }}</span>
        </template>

        <template #security-cell="{ row }">
          <div v-if="!row.original.pending" class="flex flex-wrap items-center gap-1">
            <UBadge v-if="row.original.twoFactorEnabled" color="success" variant="subtle" size="xs" icon="i-lucide-shield-check">2FA</UBadge>
            <UBadge v-if="row.original.hasPasskey" color="info" variant="subtle" size="xs" icon="i-lucide-key-round">Passkey</UBadge>
            <span v-if="!row.original.twoFactorEnabled && !row.original.hasPasskey" class="text-xs text-gray-400">Password only</span>
          </div>
          <span v-else class="text-xs text-gray-400">—</span>
        </template>

        <template #actions-cell="{ row }">
          <div class="flex justify-end items-center gap-1">
            <UButton
              v-if="row.original.pending || row.original.invitation"
              icon="i-lucide-send"
              variant="soft"
              size="xs"
              :title="`Email them a fresh invitation link (it works for ${INVITATION_TTL_DAYS} days)`"
              :loading="isRunning(`resend:${row.original.id}`)"
              :aria-label="`Resend invite to ${row.original.email}`"
              @click="resendInvite(row.original.id)"
            >
              <span class="hidden 2xl:inline">Resend invite</span>
            </UButton>

            <template v-if="isSuperAdmin && row.original.id !== currentUser?.id && !row.original.pending">
              <UButton
                v-if="row.original.twoFactorEnabled"
                icon="i-lucide-shield-off"
                variant="ghost"
                color="warning"
                size="xs"
                title="Reset two-step sign-in"
                :loading="isRunning(`reset-2fa:${row.original.id}`)"
                @click="resetTwoFactor(row.original.id)"
              />
              <UButton
                v-if="row.original.role !== 'super_admin'"
                icon="i-lucide-shield-plus"
                variant="ghost"
                color="warning"
                size="xs"
                title="Grant super admin"
                :loading="isRunning(`super-admin:${row.original.id}`)"
                @click="setSuperAdmin(row.original.id, true)"
              />
              <UButton
                v-else
                icon="i-lucide-shield-minus"
                variant="ghost"
                color="warning"
                size="xs"
                title="Revoke super admin (downgrades to admin)"
                :loading="isRunning(`super-admin:${row.original.id}`)"
                @click="setSuperAdmin(row.original.id, false)"
              />
            </template>

            <UButton
              v-if="row.original.invitation"
              icon="i-lucide-mail-x"
              variant="ghost"
              color="neutral"
              size="xs"
              :title="`Withdraw the invitation (they stay ${roleWithArticle(row.original.role)})`"
              :loading="isRunning(`withdraw:${row.original.id}`)"
              @click="withdrawInvitation(row.original)"
            />
            <UButton
              v-if="row.original.role !== 'super_admin' && row.original.id !== currentUser?.id"
              icon="i-lucide-trash-2"
              color="error"
              variant="ghost"
              size="xs"
              :title="row.original.pending && row.original.invitationExpiresAt ? 'Withdraw invitation' : 'Remove from this site'"
              :loading="isRunning(`remove:${row.original.id}`)"
              @click="removeUser(row.original)"
            />
          </div>
        </template>
      </UTable>
    </UCard>

    <UAlert
      v-if="emailWarning"
      icon="i-lucide-mail-warning"
      color="warning"
      variant="soft"
      :title="emailWarning.title"
      :description="emailWarning.description"
      close
      @update:open="emailWarning = null"
    />

    <UAlert
      v-if="bulkProblems.length"
      icon="i-lucide-list-checks"
      color="warning"
      variant="soft"
      title="Some addresses need a look"
      close
      @update:open="bulkProblems = []"
    >
      <template #description>
        <ul class="list-disc pl-4 space-y-0.5">
          <li v-for="p in bulkProblems" :key="p">{{ p }}</li>
        </ul>
      </template>
    </UAlert>

    <UModal v-model:open="showInvite" title="Invite people">
      <template #body>
        <div class="space-y-4">
          <UTabs v-model="inviteMode" :items="inviteModeOptions" :content="false" size="sm" />

          <template v-if="inviteMode === 'one'">
            <UFormField label="Full name" required>
              <UInput v-model="inviteForm.name" placeholder="Jane Smith" class="w-full" autofocus />
            </UFormField>

            <UFormField label="Email address" required>
              <UInput v-model="inviteForm.email" type="email" placeholder="jane@example.com" class="w-full" />
            </UFormField>
          </template>

          <UFormField
            v-else
            label="Email addresses"
            required
            :help="`One per line, or separated by commas. Up to ${BULK_INVITE_MAX} at a time. Until they set their own, names come from their address.`"
            :error="bulkEmails.length > BULK_INVITE_MAX ? `That's ${bulkEmails.length} addresses: send up to ${BULK_INVITE_MAX} at a time.` : undefined"
          >
            <UTextarea v-model="inviteForm.emails" :rows="6" placeholder="jane@example.com&#10;sam@example.com" class="w-full" autofocus />
            <p v-if="bulkEmails.length" class="mt-1 text-xs text-gray-500 dark:text-gray-400">{{ bulkEmails.length }} {{ bulkEmails.length === 1 ? 'address' : 'addresses' }}</p>
          </UFormField>

          <UFormField label="Role" :description="ROLE_DESCRIPTIONS[inviteForm.role]">
            <USelect v-model="inviteForm.role" :items="roleOptions" class="w-full" />
          </UFormField>
        </div>
      </template>

      <template #footer>
        <div class="flex justify-end gap-2">
          <UButton variant="ghost" @click="showInvite = false">Cancel</UButton>
          <UButton
            :loading="isRunning('invite')"
            :disabled="!canSendInvite"
            @click="invite"
          >
            {{ inviteMode === 'several' && bulkEmails.length > 1 ? `Send ${bulkEmails.length} invitations` : 'Send invitation' }}
          </UButton>
        </div>
      </template>
    </UModal>
  </AdminPage>
</template>

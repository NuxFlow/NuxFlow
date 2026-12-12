<script setup lang="ts">
// Signed-in devices: every browser signed in to this account, with "Sign out" on each and
// "Sign out everywhere else". Ending one also ends the site sessions that hang off it (and a
// member pool notices within a minute — see CLAUDE.md, "Sign-in across pools"). Only where
// Better Auth runs (the accounts origin, or a same-origin install); never on a site's domain
// under central sign-in.

interface DeviceSession {
  id: string
  token: string
  userAgent?: string | null
  ipAddress?: string | null
  createdAt: string | Date
  updatedAt: string | Date
}

const authClient = useAuthClient()
const { run, isRunning } = useAdminAction()
const { confirm } = useConfirm()
const sessions = ref<DeviceSession[]>([])
const currentToken = ref<string | null>(null)
const loaded = ref(false)
// Better Auth lists devices only for a sign-in made in the last day (SESSION_NOT_FRESH), and
// any other failure used to leave the card silently empty (QA BUG-001).
const loadProblem = ref<'not_fresh' | 'failed' | null>(null)
const route = useRoute()
const { reauthUrl } = useAccounts()

async function load() {
  // Not useAdminAction(): a quiet load; the card says if it failed.
  try {
    const [list, current] = await Promise.all([authClient.listSessions(), authClient.getSession()])
    const code = (list.error as { code?: string } | null | undefined)?.code
    loadProblem.value = list.error ? (code === 'SESSION_NOT_FRESH' ? 'not_fresh' : 'failed') : null
    sessions.value = ((list.data ?? []) as DeviceSession[]).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)))
    currentToken.value = current.data?.session?.token ?? null
  }
  catch {
    loadProblem.value = 'failed'
  }
  finally {
    loaded.value = true
  }
}
onMounted(load)

function device(ua: string | null | undefined): string {
  if (!ua) return 'Unknown device'
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'A browser'
  const os = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'an unknown system'
  return `${browser} on ${os}`
}

const others = computed(() => sessions.value.filter(s => s.token !== currentToken.value))

async function signOutOne(s: DeviceSession) {
  await run(async () => {
    throwIfAuthError(await authClient.revokeSession({ token: s.token }))
    await load()
  }, { key: s.id, successTitle: 'Signed out that device', errorTitle: "Couldn't sign out that device" })
}

async function signOutOthers() {
  const ok = await confirm({
    title: 'Sign out everywhere else?',
    description: 'Every other browser and device signed in to your account is signed out, on every site. This one stays signed in.',
    confirmLabel: 'Sign out others',
  })
  if (!ok) return
  await run(async () => {
    throwIfAuthError(await authClient.revokeOtherSessions())
    await load()
  }, { key: 'others', successTitle: 'Signed out everywhere else', errorTitle: "Couldn't sign the other devices out" })
}
</script>

<template>
  <UCard>
    <template #header>
      <div class="flex items-center justify-between gap-2">
        <div>
          <p class="text-sm font-semibold text-gray-900 dark:text-white">Signed-in devices</p>
          <p class="text-xs text-gray-500 dark:text-gray-400 mt-0.5">Where your account is signed in now. Sign out anything you don't recognise, then change your password.</p>
        </div>
        <UButton v-if="others.length" size="xs" variant="soft" color="error" :loading="isRunning('others')" @click="signOutOthers">Sign out everywhere else</UButton>
      </div>
    </template>
    <p v-if="!loaded" class="text-sm text-gray-400">Loading…</p>
    <p v-else-if="loadProblem === 'not_fresh'" class="text-sm text-gray-600 dark:text-gray-300">
      For your security, sign in again to see and sign out your devices.
      <NuxtLink :to="reauthUrl(route.fullPath)" class="text-primary-600 dark:text-primary-400 font-medium hover:underline">Sign in again</NuxtLink>
    </p>
    <p v-else-if="loadProblem === 'failed'" class="text-sm text-gray-600 dark:text-gray-300">
      Your devices couldn't be loaded. Reload the page to try again.
    </p>
    <ul v-else class="divide-y divide-gray-100 dark:divide-gray-800 -my-2">
      <li v-for="s in sessions" :key="s.id" class="py-2.5 flex items-center justify-between gap-3">
        <div class="min-w-0">
          <p class="text-sm font-medium text-gray-900 dark:text-white">
            {{ device(s.userAgent) }}
            <UBadge v-if="s.token === currentToken" label="This device" size="xs" variant="soft" color="success" class="ml-1" />
          </p>
          <p class="text-xs text-gray-500 dark:text-gray-400">
            Last active {{ formatLocalDateTime(String(s.updatedAt)) }}<template v-if="s.ipAddress"> · {{ s.ipAddress }}</template>
          </p>
        </div>
        <UButton v-if="s.token !== currentToken" size="xs" variant="ghost" color="error" :loading="isRunning(s.id)" @click="signOutOne(s)">Sign out</UButton>
      </li>
    </ul>
  </UCard>
</template>

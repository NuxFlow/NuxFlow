<script setup lang="ts">
// Admin → Appointments: one-to-one bookings made through Book an Appointment blocks
// (server/utils/appointments.ts). Read and changed through /_nuxflow/appointments (not /api;
// see that route). Cancelling here always refunds what was paid and emails the customer.
import type { AdminAppointment, AdminAppointmentList, Attendance } from '#shared/lib/booking-types'
import { addDays, parseStoredDate, todayIn, zonedToUtc } from '@nuxflow/canvas/events'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useSeoMeta({ title: 'Appointments' })

const hydrated = ref(false)
onMounted(() => { hydrated.value = true })

const scope = ref<'upcoming' | 'past'>('upcoming')
const url = computed<string>(() => `/_nuxflow/appointments?team=${scope.value}`)
const { data, error, refresh, pending } = useFetch<AdminAppointmentList>(url, { server: false })
const { run, isRunning, toast } = useAdminAction()
const { confirm } = useConfirm()
const { can } = useSiteRole()
const isAdmin = computed(() => can('admin'))

// ── Calendar sync (subscribe feed + import busy times) ───────────────────────
const showCalendarSync = ref(false)
const busyUrlDraft = ref('')
watch(() => data.value?.busyCalendarUrl, (val) => {
  if (val !== undefined && !busyUrlDraft.value) busyUrlDraft.value = val ?? ''
}, { immediate: true })

async function copyFeedUrl() {
  const feedUrl = data.value?.calendarFeedUrl
  if (!feedUrl) return
  try {
    await navigator.clipboard.writeText(feedUrl)
    toast.add({ title: 'Calendar feed link copied', color: 'success' })
  }
  catch {
    toast.add({ title: "Couldn't copy link", description: feedUrl, color: 'error' })
  }
}

async function syncBusyCalendar(urlOverride?: string) {
  const nextUrl = urlOverride !== undefined ? urlOverride : busyUrlDraft.value.trim()
  const res = await run(() => $fetch<{ importedBusyCount: number; busyCalendarUrl: string | null }>('/_nuxflow/appointments', {
    method: 'POST',
    body: { action: 'team-sync-calendar', url: nextUrl },
  }), {
    successTitle: r => (r.busyCalendarUrl ? `Synced ${r.importedBusyCount} busy slot${r.importedBusyCount === 1 ? '' : 's'}` : 'External calendar disconnected'),
    errorTitle: "Couldn't sync calendar",
    key: 'sync-cal',
  })
  if (res) busyUrlDraft.value = res.busyCalendarUrl ?? ''
  // After a failed sync too: the status line showed the old calendar's busy count until a
  // reload, though a new address starts with none (QA BUG-041).
  await refresh()
}

// The feed shows clients' details: if the link gets out, replace it. Calendars subscribed
// to the old one stop updating and need the new link.
async function newFeedLink() {
  const ok = await confirm({
    title: 'Make a new calendar link?',
    description: 'The old link stops working at once. Calendars using it stop updating until you add the new one.',
    confirmLabel: 'Make a new link',
  })
  if (!ok) return
  const res = await run(() => $fetch<{ calendarFeedUrl: string }>('/_nuxflow/appointments', {
    method: 'POST',
    body: { action: 'team-new-feed-link' },
  }), { successTitle: 'New calendar link made', errorTitle: "Couldn't make a new link", key: 'new-feed' })
  if (res) await refresh()
}

const STATUS: Record<AdminAppointment['status'], { label: string; color: 'success' | 'warning' | 'neutral' | 'info' }> = {
  confirmed: { label: 'Booked', color: 'success' },
  pending: { label: 'Waiting for email confirmation', color: 'warning' },
  held: { label: 'Paying now', color: 'info' },
  requested: { label: 'Waiting for your approval', color: 'warning' },
  cancelled: { label: 'Cancelled', color: 'neutral' },
}

const addOpen = ref(false)
const form = reactive({
  serviceName: 'Appointment',
  date: new Date().toISOString().slice(0, 10),
  time: '10:00',
  duration: 60,
  buffer: 0,
  name: '',
  email: '',
  phone: '',
  note: '',
  sendEmail: true,
  noFollowUp: false,
})

function openAdd() {
  form.date = new Date().toISOString().slice(0, 10)
  form.name = ''
  form.email = ''
  form.phone = ''
  form.note = ''
  form.sendEmail = true
  form.noFollowUp = false
  addOpen.value = true
}

async function addBooking() {
  if (!form.serviceName.trim() || !form.name.trim() || !form.date || !form.time) return
  const res = await run(() => $fetch<{ id: string }>('/_nuxflow/appointments', {
    method: 'POST',
    body: {
      action: 'team-book',
      serviceName: form.serviceName.trim(),
      date: form.date,
      time: form.time,
      duration: Number(form.duration) || 60,
      buffer: Number(form.buffer) || 0,
      name: form.name.trim(),
      email: form.email.trim() || undefined,
      phone: form.phone.trim() || undefined,
      note: form.note.trim() || undefined,
      sendEmail: form.sendEmail,
      noFollowUp: form.noFollowUp,
    },
  }), {
    successTitle: 'Appointment added',
    errorTitle: 'Couldn\'t add the appointment',
    key: 'add',
  })
  if (res) {
    addOpen.value = false
    scope.value = 'upcoming'
    await refresh()
  }
}

async function confirmBooking(a: AdminAppointment) {
  const res = await run(() => $fetch<{ status: string }>('/_nuxflow/appointments', {
    method: 'POST',
    body: { action: 'team-confirm', id: a.id },
  }), {
    successTitle: a.status === 'requested' ? "Request approved: we've emailed them" : 'Appointment confirmed',
    errorTitle: 'Couldn\'t confirm the appointment',
    key: `confirm:${a.id}`,
  })
  if (res) await refresh()
}

// ── Requests (services with "Approve each booking yourself") ─────────────────
const requests = computed(() => (scope.value === 'upcoming' ? (data.value?.appointments ?? []).filter(a => a.status === 'requested') : []))
const declining = ref<AdminAppointment | null>(null)
const declineMessage = ref('')

function openDecline(a: AdminAppointment) {
  declining.value = a
  declineMessage.value = ''
}

async function decline() {
  const a = declining.value
  if (!a) return
  const res = await run(() => $fetch<{ refunded: boolean }>('/_nuxflow/appointments', {
    method: 'POST',
    body: { action: 'team-decline', id: a.id, message: declineMessage.value.trim() || undefined },
  }), {
    successTitle: r => (r.refunded ? 'Request declined and refunded' : 'Request declined'),
    errorTitle: "Couldn't decline the request",
    key: `decline:${a.id}`,
  })
  if (res) {
    declining.value = null
    await refresh()
  }
}

async function cancel(a: AdminAppointment) {
  const paid = a.paymentStatus === 'paid'
  const ok = await confirm({
    title: `Cancel ${a.name}'s appointment?`,
    description: `${a.service}, ${a.when}.${a.email ? ` We'll email them${paid ? ' and refund their payment in full' : ''}.` : ''}`,
    confirmLabel: 'Cancel appointment',
    color: 'error',
  })
  if (!ok) return
  const res = await run(() => $fetch<{ refunded: boolean }>('/_nuxflow/appointments', { method: 'POST', body: { action: 'team-cancel', id: a.id } }), {
    successTitle: r => (r.refunded ? 'Cancelled and refunded' : 'Appointment cancelled'),
    errorTitle: 'Couldn\'t cancel the appointment',
    key: `cancel:${a.id}`,
  })
  if (res) await refresh()
}

// Came / didn't come (QA GAP-018: only Today's bookings had it). Confirmed appointments only,
// and only from their day on — the server refuses earlier ones too.
function canMarkAttendance(a: AdminAppointment): boolean {
  if (a.status !== 'confirmed' || !data.value) return false
  const tomorrow = zonedToUtc(`${addDays(todayIn(data.value.timeZone), 1)}T00:00`, data.value.timeZone)
  const start = parseStoredDate(a.startsAt)
  return Boolean(tomorrow && start && start.getTime() < Date.parse(tomorrow))
}

async function markAttendance(a: AdminAppointment, attendance: Attendance) {
  const next = a.attendance === attendance ? null : attendance
  const res = await run(() => $fetch<{ attendance: Attendance }>('/_nuxflow/bookings-today', {
    method: 'POST',
    body: { action: 'attendance', kind: 'appointment', id: a.id, attendance: next },
  }), { errorTitle: 'Couldn\'t save that', key: `attend:${a.id}` })
  if (res) a.attendance = res.attendance
}

async function erase(a: AdminAppointment) {
  const ok = await confirm({
    title: `Erase ${a.name}'s appointment?`,
    description: `${a.service}, ${a.when} will be permanently removed from your records.`,
    confirmLabel: 'Erase details',
    color: 'error',
  })
  if (!ok) return
  const res = await run(() => $fetch<{ erased: boolean }>('/_nuxflow/appointments', { method: 'POST', body: { action: 'team-erase', id: a.id } }), {
    successTitle: 'Appointment erased',
    errorTitle: 'Couldn\'t erase the appointment',
    key: `erase:${a.id}`,
  })
  if (res) await refresh()
}
</script>

<template>
  <AdminPage width="default">
    <template #title>
      <h1 class="text-xl font-semibold tracking-tight text-highlighted">Appointments</h1>
      <p class="text-sm text-muted">
        One-to-one bookings from Book an Appointment blocks and phone bookings.
        <template v-if="can('admin')">
          Set hours, days off or blocked hours in
          <NuxtLink to="/admin/settings?tab=Appointments" class="underline text-primary">Settings → Appointments</NuxtLink>.
        </template>
      </p>
    </template>
    <template #actions>
      <UButton size="sm" icon="i-lucide-plus" @click="openAdd">New appointment</UButton>
      <UButton size="sm" :variant="showCalendarSync ? 'soft' : 'outline'" color="neutral" icon="i-lucide-calendar-sync" @click="showCalendarSync = !showCalendarSync">
        Calendar sync
      </UButton>
      <UButton size="sm" :variant="scope === 'upcoming' ? 'solid' : 'outline'" @click="scope = 'upcoming'">Upcoming</UButton>
      <UButton size="sm" :variant="scope === 'past' ? 'solid' : 'outline'" @click="scope = 'past'">Past</UButton>
      <UButton size="sm" variant="ghost" color="neutral" icon="i-lucide-refresh-cw" :loading="hydrated && pending" aria-label="Refresh appointments" @click="refresh()" />
    </template>

    <!-- Staff calendar subscribe + busy-time import -->
    <UCard v-if="showCalendarSync">
      <div class="space-y-4">
        <div class="space-y-1.5">
          <p class="text-sm font-semibold text-gray-900 dark:text-white">Subscribe to your diary</p>
          <p class="text-xs text-gray-500">
            Add this private iCal link to Apple Calendar, Google Calendar, or Outlook to see all confirmed and pending appointments automatically.
          </p>
          <div class="flex items-center gap-2">
            <UInput :model-value="data?.calendarFeedUrl ?? ''" readonly class="flex-1 font-mono text-xs" aria-label="Calendar feed URL" />
            <UButton size="sm" variant="outline" icon="i-lucide-copy" :disabled="!data?.calendarFeedUrl" @click="copyFeedUrl">Copy link</UButton>
            <UButton v-if="isAdmin" size="sm" variant="ghost" color="neutral" icon="i-lucide-rotate-ccw" :loading="isRunning('new-feed')" @click="newFeedLink">Make a new link</UButton>
          </div>
          <p class="text-xs text-gray-500">The link shows your clients' names and contact details. If it gets into the wrong hands, make a new one.</p>
        </div>

        <div class="border-t border-gray-100 dark:border-gray-800 pt-4 space-y-2">
          <p class="text-sm font-semibold text-gray-900 dark:text-white">Import busy times from an external calendar</p>
          <p class="text-xs text-gray-500">
            Paste your Google Calendar, Apple iCloud, or Outlook private iCal (<code>https://</code> or <code>webcal://</code>) address. Busy events block out booking times, and the calendar is checked again every hour. Events your calendar marks as <strong>free</strong> (Google often does this for all-day events) don't block anything — set them to Busy there.
          </p>
          <div class="flex flex-wrap items-center gap-2">
            <UInput v-model="busyUrlDraft" placeholder="https://calendar.google.com/calendar/ical/…/basic.ics" class="flex-1 min-w-60" aria-label="External calendar URL" />
            <UButton size="sm" icon="i-lucide-refresh-cw" :loading="isRunning('sync-cal')" @click="syncBusyCalendar()">Sync now</UButton>
            <UButton v-if="data?.busyCalendarUrl" size="sm" variant="ghost" color="error" :disabled="isRunning('sync-cal')" @click="syncBusyCalendar('')">Disconnect</UButton>
          </div>
          <p v-if="data?.busyCalendarError" class="text-xs text-red-500">{{ data.busyCalendarError }}</p>
          <p v-if="data?.busyCalendarSyncedAt" class="text-xs text-gray-500">
            Last synced {{ formatLocalDateTime(data.busyCalendarSyncedAt) }} · {{ data.importedBusyCount ?? 0 }} busy slot{{ data.importedBusyCount === 1 ? '' : 's' }} active.
          </p>
        </div>
      </div>
    </UCard>

    <UAlert v-if="error" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(error, 'Could not load appointments')" />

    <UAlert
      v-if="requests.length"
      color="warning"
      variant="soft"
      icon="i-lucide-inbox"
      :title="requests.length === 1 ? '1 request is waiting for your answer' : `${requests.length} requests are waiting for your answer`"
      description="The time is kept for each one until you approve or decline it. A request still unanswered when its time comes is cancelled and refunded."
    />

    <p v-if="data && !data.appointments.length" class="text-sm text-gray-500">
      {{ scope === 'upcoming' ? 'Nothing booked yet.' : 'No past appointments.' }}
    </p>

    <ul v-if="data?.appointments.length" class="space-y-2">
      <li v-for="a in data.appointments" :key="a.id" class="rounded-xl border border-gray-200 dark:border-gray-800 p-4 flex flex-wrap items-start justify-between gap-3">
        <div class="min-w-0 space-y-0.5">
          <p class="font-medium text-gray-900 dark:text-white">{{ a.when }}</p>
          <p class="text-sm">{{ a.service }} · {{ a.name }}</p>
          <p v-if="a.email || a.phone || a.price" class="text-xs text-gray-500">
            <a v-if="a.email" :href="`mailto:${a.email}`" class="underline">{{ a.email }}</a>
            <template v-if="a.phone"><template v-if="a.email"> · </template><a :href="`tel:${a.phone}`" class="underline">{{ a.phone }}</a></template>
            <template v-if="a.price"><template v-if="a.email || a.phone"> · </template>{{ formatPrice(a.price, a.currency ?? 'GBP') }}{{ a.paymentStatus === 'refunded' ? ' (refunded)' : a.paymentStatus === 'paid' ? ' paid' : '' }}</template>
          </p>
          <p v-if="a.note" class="text-xs text-gray-700 dark:text-gray-300 whitespace-pre-wrap">"{{ a.note }}"</p>
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <UBadge :color="STATUS[a.status].color" variant="soft" size="sm">{{ STATUS[a.status].label }}</UBadge>
          <template v-if="canMarkAttendance(a)">
            <UButton
              size="xs"
              :variant="a.attendance === 'attended' ? 'soft' : 'ghost'"
              :color="a.attendance === 'attended' ? 'success' : 'neutral'"
              icon="i-lucide-user-check"
              :aria-pressed="a.attendance === 'attended'"
              :disabled="isRunning(`attend:${a.id}`)"
              :data-testid="`appointment-came-${a.id}`"
              @click="markAttendance(a, 'attended')"
            >
              Came
            </UButton>
            <UButton
              size="xs"
              :variant="a.attendance === 'no_show' ? 'soft' : 'ghost'"
              :color="a.attendance === 'no_show' ? 'error' : 'neutral'"
              icon="i-lucide-user-x"
              :aria-pressed="a.attendance === 'no_show'"
              :disabled="isRunning(`attend:${a.id}`)"
              :data-testid="`appointment-no-show-${a.id}`"
              @click="markAttendance(a, 'no_show')"
            >
              {{ a.attendance === 'no_show' ? 'Didn\'t come' : 'No-show' }}
            </UButton>
          </template>
          <UButton v-if="a.status === 'pending' && scope === 'upcoming'" size="xs" variant="soft" color="success" icon="i-lucide-check" :loading="isRunning(`confirm:${a.id}`)" @click="confirmBooking(a)">Confirm</UButton>
          <template v-if="a.status === 'requested' && scope === 'upcoming'">
            <UButton size="xs" color="success" icon="i-lucide-check" :loading="isRunning(`confirm:${a.id}`)" @click="confirmBooking(a)">Approve</UButton>
            <UButton size="xs" variant="outline" color="error" icon="i-lucide-x" :loading="isRunning(`decline:${a.id}`)" @click="openDecline(a)">Decline</UButton>
          </template>
          <UButton v-if="a.status !== 'cancelled' && a.status !== 'requested' && scope === 'upcoming'" size="xs" variant="outline" color="error" :loading="isRunning(`cancel:${a.id}`)" @click="cancel(a)">Cancel</UButton>
          <UButton
            v-if="isAdmin && (a.status === 'cancelled' || a.paymentStatus !== 'paid')"
            size="xs"
            variant="ghost"
            color="error"
            icon="i-lucide-trash-2"
            :loading="isRunning(`erase:${a.id}`)"
            @click="erase(a)"
          >
            Erase
          </UButton>
        </div>
      </li>
    </ul>

    <UModal
      :open="Boolean(declining)"
      :title="declining ? `Decline ${declining.name}'s request?` : 'Decline request'"
      :description="declining ? `${declining.service}, ${declining.when}. The time becomes free again.` : undefined"
      @update:open="v => { if (!v) declining = null }"
    >
      <template #body>
        <div class="space-y-3">
          <p v-if="declining?.paymentStatus === 'paid'" class="text-sm">They've paid, so their payment is refunded in full.</p>
          <p v-if="declining?.email" class="text-sm">We'll email them to say you can't do that time, with a link to choose another.</p>
          <UFormField v-if="declining?.email" label="Add a message (optional)" hint="Included in the email">
            <UTextarea v-model="declineMessage" :rows="3" maxlength="1000" class="w-full" placeholder="e.g. I'm away that week, but could do the Tuesday after." />
          </UFormField>
        </div>
      </template>
      <template #footer>
        <div class="flex justify-end gap-2 w-full">
          <UButton variant="ghost" color="neutral" @click="declining = null">Keep the request</UButton>
          <UButton color="error" :loading="declining ? isRunning(`decline:${declining.id}`) : false" @click="decline">Decline request</UButton>
        </div>
      </template>
    </UModal>

    <UModal v-model:open="addOpen" title="Add appointment" description="Record a phone or walk-in booking directly in the diary">
      <template #body>
        <div class="space-y-4">
          <UFormField label="Service" required>
            <UInput v-model="form.serviceName" placeholder="e.g. Initial consultation" class="w-full" />
          </UFormField>
          <div class="grid grid-cols-2 gap-3">
            <UFormField label="Date" required>
              <UInput v-model="form.date" type="date" class="w-full" />
            </UFormField>
            <UFormField label="Start time" required :hint="data?.timeZone || undefined">
              <UInput v-model="form.time" type="time" class="w-full" />
            </UFormField>
          </div>
          <div class="grid grid-cols-2 gap-3">
            <UFormField label="Duration (minutes)" required>
              <UInput v-model.number="form.duration" type="number" :min="5" :max="480" class="w-full" />
            </UFormField>
            <UFormField label="Gap after (minutes)">
              <UInput v-model.number="form.buffer" type="number" :min="0" :max="240" class="w-full" />
            </UFormField>
          </div>
          <UFormField label="Customer name" required>
            <UInput v-model="form.name" placeholder="Full name" class="w-full" />
          </UFormField>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <UFormField label="Email (optional)">
              <UInput v-model="form.email" type="email" placeholder="customer@example.com" class="w-full" />
            </UFormField>
            <UFormField label="Phone (optional)">
              <UInput v-model="form.phone" type="tel" placeholder="+44…" class="w-full" />
            </UFormField>
          </div>
          <UFormField label="Note (optional)">
            <UTextarea v-model="form.note" :rows="3" placeholder="Any details for the appointment…" class="w-full" />
          </UFormField>
          <UCheckbox v-if="form.email.trim()" v-model="form.sendEmail" label="Send confirmation email with calendar link" />
          <UCheckbox v-if="form.email.trim() && data?.followUp" v-model="form.noFollowUp" label="Don't send the follow-up email" description="Ask them: they can say no to the thank-you email you send after appointments." />
        </div>
      </template>
      <template #footer>
        <div class="flex justify-end gap-2 w-full">
          <UButton variant="ghost" @click="addOpen = false">Cancel</UButton>
          <UButton icon="i-lucide-calendar-plus" :loading="isRunning('add')" :disabled="!form.serviceName.trim() || !form.name.trim() || !form.date || !form.time" @click="addBooking">Add appointment</UButton>
        </div>
      </template>
    </UModal>
  </AdminPage>
</template>

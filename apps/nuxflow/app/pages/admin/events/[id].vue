<script setup lang="ts">
import { formatEventWhen } from '@nuxflow/canvas/events'
import type { AdminRsvp, AdminRsvpList, Attendance, RsvpStatus } from '#shared/lib/booking-types'

definePageMeta({ layout: 'admin', middleware: ['auth'] })

const route = useRoute()
const id = computed(() => route.params.id as string)

// The date being looked at, for a repeating event. Empty until its dates have loaded.
const date = ref('')

const { data, error, refresh } = useFetch<AdminRsvpList>('/api/v1/rsvps', {
  query: computed(() => ({ event: id.value, date: date.value || undefined })),
  server: false,
})

// Opens on the next date; the list came back with every date's bookings until one is chosen.
watch(data, (list) => {
  if (!date.value && list?.dates?.length) {
    const now = new Date().toISOString().slice(0, 10)
    date.value = list.dates.find(d => d.date >= now)?.date ?? list.dates[0]!.date
  }
})

const dateOptions = computed(() => (data.value?.dates ?? []).map(d => ({ label: d.when, value: d.date })))
const csvUrl = computed(() => `/api/v1/rsvps?event=${id.value}${date.value ? `&date=${date.value}` : ''}&format=csv`)

useHead({ title: computed(() => (data.value ? `Attendees: ${data.value.event.title}` : 'Attendees')) })

const when = computed(() => (data.value?.event.eventStartAt
  ? formatEventWhen({ eventStartAt: data.value.event.eventStartAt, eventEndAt: data.value.event.eventEndAt, eventAllDay: data.value.event.eventAllDay }, data.value.event.timeZone)
  : 'No date yet'))

const statusFilter = ref<RsvpStatus | 'all' | 'attended' | 'no_show'>('all')
const filterOptions = [
  { label: 'Everyone', value: 'all' },
  { label: 'Coming', value: 'confirmed' },
  { label: 'Came', value: 'attended' },
  { label: 'Didn\'t come', value: 'no_show' },
  { label: 'Waitlist', value: 'waitlist' },
  { label: 'Not yet confirmed', value: 'pending' },
  { label: 'Paying now', value: 'held' },
  { label: 'Place offered', value: 'offered' },
  { label: 'Cancelled', value: 'cancelled' },
]
const rows = computed(() => (data.value?.rsvps ?? []).filter((r) => {
  const filter = statusFilter.value
  if (filter === 'all') return true
  if (filter === 'attended' || filter === 'no_show') return r.attendance === filter
  return r.status === filter
}))

// Who came, out of those booked. Places, not bookings, like the other counts.
const attendanceTotals = computed(() => {
  let came = 0
  let missed = 0
  for (const r of data.value?.rsvps ?? []) {
    if (r.status !== 'confirmed') continue
    if (r.attendance === 'attended') came += r.seats
    if (r.attendance === 'no_show') missed += r.seats
  }
  return { came, missed }
})

const statusLabel: Record<RsvpStatus, string> = { pending: 'Not yet confirmed', held: 'Paying now', offered: 'Place offered', confirmed: 'Coming', waitlist: 'Waitlist', cancelled: 'Cancelled' }
const statusColor: Record<RsvpStatus, 'neutral' | 'success' | 'warning' | 'error'> = { pending: 'neutral', held: 'warning', offered: 'warning', confirmed: 'success', waitlist: 'warning', cancelled: 'error' }

function paymentLabel(row: AdminRsvp): string {
  if (row.paymentStatus === 'refunded') return row.paymentMethod === 'pass' ? 'Sessions returned' : 'Refunded'
  if (row.paymentStatus !== 'paid') return row.status === 'confirmed' && data.value?.event.eventPrice ? 'Not paid online' : ''
  if (row.paymentMethod === 'pass') return row.creditsSpent === 1 ? 'Class pass (1 session)' : `Class pass (${row.creditsSpent} sessions)`
  if (row.paymentMethod === 'door') return row.amountPaid != null && row.amountPaid > 0 ? `${formatPrice(row.amountPaid, row.currency ?? 'USD')} (at the door)` : 'Paid at the door'
  return row.amountPaid != null ? formatPrice(row.amountPaid, row.currency ?? 'USD') : 'Paid'
}

/** A Stripe discount code and Stripe Tax, under the amount. */
function paymentNote(row: { amountDiscount: number | null, discountCode: string | null, amountTax: number | null, currency: string | null }): string {
  const parts: string[] = []
  if (row.amountDiscount) parts.push(`${formatPrice(row.amountDiscount, row.currency ?? 'USD')} off${row.discountCode ? ` (${row.discountCode})` : ''}`)
  if (row.amountTax) parts.push(`${formatPrice(row.amountTax, row.currency ?? 'USD')} tax`)
  return parts.join(' · ')
}

const columns = [
  { accessorKey: 'name', header: 'Name' },
  { accessorKey: 'email', header: 'Email' },
  { accessorKey: 'seats', header: 'Places' },
  { accessorKey: 'status', header: 'Status' },
  { id: 'payment', header: 'Payment' },
  { id: 'attendance', header: 'Came?' },
  { accessorKey: 'createdAt', header: 'Asked' },
  { id: 'actions', header: actionsHeader },
]

const { run, isRunning } = useAdminAction()

const { confirm } = useConfirm()

async function setStatus(row: AdminRsvp, status: 'confirmed' | 'waitlist' | 'cancelled') {
  // Cancelling emails the person and may move money, so it asks first (QA GAP-016).
  if (status === 'cancelled') {
    const refund = row.paymentStatus === 'paid' && row.paymentMethod !== 'door'
    const ok = await confirm({
      title: refund ? `Cancel ${row.name}'s place and refund them?` : `Cancel ${row.name}'s place?`,
      description: refund
        ? 'They get their money back and an email saying their place is cancelled. The next person waiting is offered the place.'
        : 'They get an email saying their place is cancelled. The next person waiting is offered the place.',
      confirmLabel: refund ? 'Cancel and refund' : 'Cancel their place',
      color: 'error',
    })
    if (!ok) return
  }
  const url: string = `/api/v1/rsvps/${row.id}`
  await run(() => $fetch<Record<string, unknown>, string>(url, { method: 'PATCH', body: { status } }), {
    key: `row:${row.id}`,
    successTitle: `${row.name} is now: ${statusLabel[status]}`,
    errorTitle: `Couldn't update ${row.name}`,
  })
  await refresh()
}

async function markPaid(row: AdminRsvp) {
  const url: string = `/api/v1/rsvps/${row.id}`
  await run(() => $fetch<Record<string, unknown>, string>(url, { method: 'PATCH', body: { paymentStatus: 'paid' } }), {
    key: `row:${row.id}`,
    successTitle: `${row.name} marked as paid at the door`,
    errorTitle: `Couldn't mark ${row.name} as paid`,
  })
  await refresh()
}

async function markAttendance(row: AdminRsvp, attendance: Attendance) {
  const url: string = `/api/v1/rsvps/${row.id}`
  await run(() => $fetch<Record<string, unknown>, string>(url, { method: 'PATCH', body: { attendance } }), {
    key: `row:${row.id}`,
    errorTitle: `Couldn't update ${row.name}`,
  })
  await refresh()
}

function rowActions(row: AdminRsvp) {
  const actions = []
  if (row.status === 'confirmed') {
    if (row.attendance !== 'attended') actions.push({ label: 'Mark as came', icon: 'i-lucide-user-check', onSelect: () => markAttendance(row, 'attended') })
    if (row.attendance !== 'no_show') actions.push({ label: 'Mark as didn\'t come', icon: 'i-lucide-user-x', onSelect: () => markAttendance(row, 'no_show') })
    if (row.attendance) actions.push({ label: 'Clear came / didn\'t come', icon: 'i-lucide-eraser', onSelect: () => markAttendance(row, null) })
  }
  if (row.status !== 'confirmed') actions.push({ label: 'Mark as coming', icon: 'i-lucide-check', onSelect: () => setStatus(row, 'confirmed') })
  if (row.status !== 'cancelled' && row.paymentStatus !== 'paid' && (data.value?.event.eventPrice ?? 0) > 0) {
    actions.push({ label: 'Mark paid at the door', icon: 'i-lucide-banknote', onSelect: () => markPaid(row) })
  }
  if (row.status === 'confirmed' && row.paymentStatus !== 'paid') actions.push({ label: 'Move to waitlist', icon: 'i-lucide-clock', onSelect: () => setStatus(row, 'waitlist') })
  if (row.status !== 'cancelled') {
    actions.push({ label: row.paymentStatus === 'paid' && row.paymentMethod !== 'door' ? 'Cancel and refund' : 'Cancel their place', icon: 'i-lucide-x', onSelect: () => setStatus(row, 'cancelled') })
  }
  actions.push({ label: 'Erase their details', icon: 'i-lucide-trash-2', color: 'error' as const, onSelect: () => { eraseRow.value = row } })
  return [actions]
}

// Erasing removes the row for good, for when someone asks for their details to be removed.
const eraseRow = ref<AdminRsvp | null>(null)
const eraseOpen = computed({
  get: () => Boolean(eraseRow.value),
  set: (open) => {
    if (!open) eraseRow.value = null
  },
})

async function erase() {
  const row = eraseRow.value
  if (!row) return
  const url: string = `/api/v1/rsvps/${row.id}`
  await run(() => $fetch<Record<string, unknown>, string>(url, { method: 'DELETE' }), {
    key: 'erase',
    successTitle: `${row.name}'s details were erased`,
    errorTitle: `Couldn't erase ${row.name}'s details`,
  })
  eraseRow.value = null
  await refresh()
}

// Adding someone by hand, e.g. a booking taken over the phone.
const addOpen = ref(false)
const addForm = reactive({ name: '', email: '', seats: 1, sendEmail: false })

async function addPerson() {
  await run(async () => {
    await $fetch<Record<string, unknown>, string>('/api/v1/rsvps', { method: 'POST', body: { action: 'add', event: id.value, date: date.value || undefined, ...addForm, seats: Number(addForm.seats) } })
    addOpen.value = false
    Object.assign(addForm, { name: '', email: '', seats: 1, sendEmail: false })
    await refresh()
  }, { key: 'add', successTitle: 'Added to the list', errorTitle: 'Couldn\'t add them' })
}

// Emailing everyone booked on this event (or on the selected occurrence date).
const emailOpen = ref(false)
const emailForm = reactive({ subject: '', message: '', includeWaitlist: false })
const confirmedOnDate = computed(() => (data.value?.rsvps ?? []).filter(r => r.status === 'confirmed').length)

function openEmailModal() {
  emailForm.subject = data.value?.event.title ? `Update: ${data.value.event.title}` : ''
  emailForm.message = ''
  emailForm.includeWaitlist = false
  emailOpen.value = true
}

async function sendAttendeeEmail() {
  await run(async () => {
    const result = await $fetch<{ total: number; sent: number; failed: number }, string>('/api/v1/rsvps', {
      method: 'POST',
      body: {
        action: 'email-attendees',
        event: id.value,
        date: date.value || undefined,
        subject: emailForm.subject,
        message: emailForm.message,
        includeWaitlist: emailForm.includeWaitlist,
      },
    })
    emailOpen.value = false
    if (result.total === 0) throw new Error('No matching attendees to email.')
    if (result.failed > 0) throw new Error(`Sent ${result.sent} of ${result.total} emails (${result.failed} failed).`)
    return result
  }, {
    key: 'email-attendees',
    successTitle: result => `Emailed ${result.sent} ${result.sent === 1 ? 'attendee' : 'attendees'}`,
    errorTitle: 'Couldn\'t send attendee email',
  })
}

// Calling off a date: everyone gets their money or sessions back and an email.
const cancelDateOpen = ref(false)
const chosenWhen = computed(() => data.value?.dates?.find(d => d.date === date.value)?.when ?? when.value)
const activeOnDate = computed(() => (data.value?.rsvps ?? []).filter(r => r.status !== 'cancelled').length)

async function cancelDate() {
  await run(async () => {
    const result = await $fetch<{ cancelled: number; failed: number }, string>('/api/v1/rsvps', {
      method: 'POST',
      body: { action: 'cancel-date', event: id.value, date: date.value || undefined },
    })
    cancelDateOpen.value = false
    await refresh()
    if (result.failed > 0) throw new Error(`${result.failed} ${result.failed === 1 ? 'refund was' : 'refunds were'} refused by Stripe and those bookings are still on the list. Try again, or check Stripe.`)
    return result
  }, {
    key: 'cancel-date',
    successTitle: result => `Date cancelled. ${result.cancelled} ${result.cancelled === 1 ? 'person has' : 'people have'} been told.`,
    errorTitle: 'Couldn\'t cancel everything',
  })
}
</script>

<template>
  <AdminPage
    :title="data?.event.title ?? 'Attendees'"
    :description="data ? when : undefined"
    :back-to="`/admin/content/${id}`"
    back-label="Back to event"
    width="default"
  >
    <template #actions>
      <!-- Not useAdminAction(): a plain download link, which the browser handles itself. -->
      <UButton :href="csvUrl" external variant="outline" color="neutral" size="sm" icon="i-lucide-download">Export CSV</UButton>
      <UButton variant="outline" color="neutral" size="sm" icon="i-lucide-mail" :disabled="confirmedOnDate === 0" @click="openEmailModal">Email attendees</UButton>
      <UButton size="sm" icon="i-lucide-user-plus" @click="addOpen = true">Add someone</UButton>
      <UButton size="sm" variant="outline" color="error" icon="i-lucide-calendar-x" @click="cancelDateOpen = true">{{ data?.dates ? 'Cancel this date' : 'Cancel event' }}</UButton>
    </template>

    <UAlert v-if="error" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(error, 'Could not load the attendee list')" />
    <UAlert
      v-if="data && !data.event.eventRsvpEnabled"
      color="neutral"
      variant="soft"
      icon="i-lucide-info"
      description="RSVPs are switched off for this event, so visitors can't sign up on its page. Turn them on in the event's details."
    />

    <UFormField v-if="data?.dates" label="Date">
      <USelect v-model="date" :items="dateOptions" class="w-full sm:w-96" />
    </UFormField>

    <div v-if="data" class="grid grid-cols-2 sm:grid-cols-4 gap-3">
      <UCard>
        <p class="text-xs text-gray-500 dark:text-gray-400">Coming</p>
        <p class="text-2xl font-bold">{{ data.counts.confirmed }}<span v-if="data.event.eventRsvpCapacity" class="text-sm font-normal text-gray-400"> / {{ data.event.eventRsvpCapacity }}</span></p>
      </UCard>
      <UCard>
        <p class="text-xs text-gray-500 dark:text-gray-400">Waitlist</p>
        <p class="text-2xl font-bold">{{ data.counts.waitlist }}</p>
      </UCard>
      <UCard>
        <p class="text-xs text-gray-500 dark:text-gray-400">Not yet confirmed</p>
        <p class="text-2xl font-bold">{{ data.counts.pending }}</p>
      </UCard>
      <UCard>
        <p class="text-xs text-gray-500 dark:text-gray-400">Cancelled</p>
        <p class="text-2xl font-bold">{{ data.counts.cancelled }}</p>
      </UCard>
    </div>

    <UCard>
      <div class="flex justify-end mb-3">
        <USelect v-model="statusFilter" :items="filterOptions" size="sm" class="w-44" aria-label="Filter by status" />
      </div>
      <p v-if="data && rows.length === 0" class="text-sm text-gray-500 dark:text-gray-400 py-6 text-center">Nobody here yet.</p>
      <UTable v-else :data="rows" :columns="columns">
        <template #status-cell="{ row }">
          <UBadge :color="statusColor[row.original.status]" variant="soft" size="xs">{{ statusLabel[row.original.status] }}</UBadge>
        </template>
        <template #payment-cell="{ row }">
          <span class="text-sm">{{ paymentLabel(row.original) }}</span>
          <span v-if="row.original.paymentStatus && paymentNote(row.original)" class="block text-xs text-gray-400">{{ paymentNote(row.original) }}</span>
        </template>
        <template #attendance-cell="{ row }">
          <UBadge v-if="row.original.attendance === 'attended'" color="success" variant="subtle" size="xs">Came</UBadge>
          <UBadge v-else-if="row.original.attendance === 'no_show'" color="error" variant="subtle" size="xs">Didn't come</UBadge>
        </template>
        <template #createdAt-cell="{ row }">
          <span class="text-sm text-gray-400">{{ formatLocalDate(row.original.createdAt) }}</span>
        </template>
        <template #actions-cell="{ row }">
          <div class="flex justify-end">
            <UDropdownMenu :items="rowActions(row.original)">
              <UButton variant="ghost" size="xs" icon="i-lucide-ellipsis" :loading="isRunning(`row:${row.original.id}`)" :aria-label="`Actions for ${row.original.name}`" />
            </UDropdownMenu>
          </div>
        </template>
      </UTable>
      <p v-if="attendanceTotals.came || attendanceTotals.missed" class="text-sm text-gray-500 dark:text-gray-400 mt-3" data-testid="attendance-totals">
        {{ attendanceTotals.came }} came, {{ attendanceTotals.missed }} didn't come.
      </p>
      <p class="text-xs text-gray-400 mt-3">Moving someone or cancelling their place emails them, and cancelling refunds whatever they paid. Places freed up go to the waitlist automatically. Marking who came or didn't come emails nobody.</p>
    </UCard>

    <UModal
      v-model:open="emailOpen"
      title="Email attendees"
      :description="data?.dates && date ? `Sends to everyone confirmed for ${chosenWhen}.` : data?.dates ? 'Sends to everyone confirmed for a date still to come.' : 'Sends to everyone confirmed for this event.'"
    >
      <template #body>
        <form id="email-attendees" class="space-y-3" @submit.prevent="sendAttendeeEmail">
          <UFormField label="Subject" required>
            <UInput v-model="emailForm.subject" required maxlength="200" class="w-full" />
          </UFormField>
          <UFormField label="Message" required description="Sent as plain text. Blank lines start a new paragraph.">
            <UTextarea v-model="emailForm.message" required :rows="5" maxlength="10000" class="w-full" />
          </UFormField>
          <UCheckbox v-model="emailForm.includeWaitlist" label="Also include people on the waitlist" />
        </form>
      </template>
      <template #footer>
        <UButton variant="outline" color="neutral" @click="emailOpen = false">Cancel</UButton>
        <UButton type="submit" form="email-attendees" icon="i-lucide-send" :loading="isRunning('email-attendees')">Send email</UButton>
      </template>
    </UModal>

    <UModal v-model:open="addOpen" title="Add someone" description="They're added as coming, even if the event is full.">
      <template #body>
        <form id="add-attendee" class="space-y-3" @submit.prevent="addPerson">
          <UFormField label="Name" required><UInput v-model="addForm.name" required maxlength="100" class="w-full" /></UFormField>
          <UFormField label="Email" required><UInput v-model="addForm.email" type="email" required maxlength="254" class="w-full" /></UFormField>
          <UFormField label="Places"><UInput v-model.number="addForm.seats" type="number" min="1" max="1000" class="w-24" /></UFormField>
          <UCheckbox v-model="addForm.sendEmail" label="Email them to say they're booked" description="With the date, an Add to my calendar link and a link to cancel." />
        </form>
      </template>
      <template #footer>
        <UButton variant="outline" color="neutral" @click="addOpen = false">Cancel</UButton>
        <UButton type="submit" form="add-attendee" :loading="isRunning('add')">Add</UButton>
      </template>
    </UModal>

    <UModal
      v-model:open="cancelDateOpen"
      title="Cancel this date?"
      :description="`${chosenWhen}. ${activeOnDate === 1 ? '1 booking' : `${activeOnDate} bookings`} will be cancelled. Everyone gets back what they paid, and an email.`"
    >
      <template #footer>
        <UButton variant="outline" color="neutral" @click="cancelDateOpen = false">Keep</UButton>
        <UButton color="error" :loading="isRunning('cancel-date')" @click="cancelDate">Cancel it</UButton>
      </template>
    </UModal>

    <UModal v-model:open="eraseOpen" title="Erase these details?" :description="eraseRow ? `${eraseRow.name} (${eraseRow.email}) will be removed from this event for good.` : ''">
      <template #footer>
        <UButton variant="outline" color="neutral" @click="eraseOpen = false">Keep</UButton>
        <UButton color="error" :loading="isRunning('erase')" @click="erase">Erase</UButton>
      </template>
    </UModal>
  </AdminPage>
</template>

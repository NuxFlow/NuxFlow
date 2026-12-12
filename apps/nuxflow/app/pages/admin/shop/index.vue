<script setup lang="ts">
import { currencyDecimals, fromMinorUnits, toMinorUnits } from '#shared/lib/money'
import { ulid } from 'ulid'
import { MAX_DELIVERY_OPTIONS, type ShopSettings } from '#shared/lib/shop'
import type { ShopStatus } from '#shared/lib/shop-types'

definePageMeta({ layout: 'admin', middleware: ['auth'] })
useHead({ title: 'Shop' })

const { data, error, refresh } = useFetch<ShopStatus>('/api/v1/shop', { server: false })
const { run, isRunning } = useAdminAction()
const access = useAdminAccessState()
// The Merchant Center feed lives on this site's own address.
const feedUrl = `${useRequestURL().origin}/products.xml`

const form = reactive({
  currency: 'GBP',
  pricesIncludeTax: true,
  stripeTax: false,
  // Typed as text ("GB, IE, US"); sent as a list.
  countries: 'GB',
  // Each option's countries are typed as text too; blank means every country above.
  delivery: [{ id: 'standard', label: 'Standard delivery', countries: '', rate: 0, perKg: 0, freeOver: null as number | null }],
  collectionEnabled: false,
  collectionLabel: 'Collect in person',
  collectionInstructions: '',
  collectionLeadMinutes: 60,
  collectionDays: 3,
  discountCodes: false,
  askPhone: false,
  askNote: false,
  lowStockAt: 3,
  editorsHandleOrders: false,
  noteLabel: 'Gift message or delivery note',
  receiptName: '',
  receiptAddress: '',
  vatNumber: '',
  companyNumber: '',
  returnsPage: '',
  downloadLimit: 5,
  downloadDays: 30,
  downloadConsent: true,
})
// Yen has no decimals, a few currencies have three.
const priceStep = computed(() => {
  const d = /^[A-Z]{3}$/i.test(form.currency) ? currencyDecimals(form.currency) : 2
  return d ? (1 / 10 ** d).toFixed(d) : '1'
})
watch(() => data.value?.settings, (s) => {
  if (!s) return
  Object.assign(form, {
    currency: s.currency,
    pricesIncludeTax: s.pricesIncludeTax,
    stripeTax: s.stripeTax,
    countries: s.shippingCountries.join(', '),
    delivery: s.deliveryOptions.map(o => ({
      id: o.id,
      label: o.label,
      countries: o.countries.join(', '),
      rate: fromMinorUnits(o.rateMinor, s.currency),
      perKg: fromMinorUnits(o.perKgMinor, s.currency),
      freeOver: o.freeOverMinor === null ? null : fromMinorUnits(o.freeOverMinor, s.currency),
    })),
    collectionEnabled: s.collectionEnabled,
    collectionLabel: s.collectionLabel,
    collectionInstructions: s.collectionInstructions,
    collectionLeadMinutes: s.collectionLeadMinutes,
    collectionDays: s.collectionDays,
    discountCodes: s.discountCodes,
    askPhone: s.askPhone,
    askNote: s.askNote,
    lowStockAt: s.lowStockAt,
    editorsHandleOrders: s.editorsHandleOrders,
    noteLabel: s.noteLabel,
    receiptName: s.receiptName,
    receiptAddress: s.receiptAddress,
    vatNumber: s.vatNumber,
    companyNumber: s.companyNumber,
    returnsPage: s.returnsPage,
    downloadLimit: s.downloadLimit,
    downloadDays: s.downloadDays,
    downloadConsent: s.downloadConsent,
  })
}, { immediate: true })

const taxItems = [
  { label: 'Prices include tax (usual in the UK and EU)', value: 'inclusive' },
  { label: 'Tax is added at checkout (usual in the US)', value: 'exclusive' },
]
const taxMode = computed({
  get: () => (form.pricesIncludeTax ? 'inclusive' : 'exclusive'),
  set: (v: string) => { form.pricesIncludeTax = v === 'inclusive' },
})

const splitCountries = (text: string) => text.split(/[\s,]+/).map(c => c.trim().toUpperCase()).filter(Boolean)

function addDeliveryOption() {
  form.delivery.push({ id: ulid().toLowerCase(), label: form.delivery.length ? 'Express' : 'Standard delivery', countries: '', rate: 0, perKg: 0, freeOver: null })
}

async function setEnabled(enabled: boolean) {
  await run(async () => {
    const result = await $fetch<{ settings: ShopSettings }, string>('/api/v1/shop', { method: 'POST', body: { action: 'settings', enabled } })
    if (access.value) access.value = { ...access.value, shop: result.settings.enabled }
    await refresh()
  }, { key: 'switch', successTitle: enabled ? 'The shop is on' : 'The shop is off', errorTitle: enabled ? 'Couldn\'t turn the shop on' : 'Couldn\'t turn the shop off' })
}

async function saveSettings() {
  await run(async () => {
    const config = {
      currency: form.currency,
      pricesIncludeTax: form.pricesIncludeTax,
      stripeTax: form.stripeTax,
      shippingCountries: splitCountries(form.countries),
      deliveryOptions: form.delivery.map(o => ({
        id: o.id,
        label: o.label.trim() || 'Delivery',
        countries: splitCountries(o.countries),
        rateMinor: toMinorUnits(Number(o.rate) || 0, form.currency),
        perKgMinor: toMinorUnits(Number(o.perKg) || 0, form.currency),
        freeOverMinor: o.freeOver === null || String(o.freeOver) === '' ? null : toMinorUnits(Number(o.freeOver), form.currency),
      })),
      collectionEnabled: form.collectionEnabled,
      collectionLabel: form.collectionLabel.trim() || 'Collect in person',
      collectionInstructions: form.collectionInstructions.trim(),
      collectionLeadMinutes: Number(form.collectionLeadMinutes) || 0,
      collectionDays: Number(form.collectionDays) || 0,
      discountCodes: form.discountCodes,
      askPhone: form.askPhone,
      askNote: form.askNote,
      lowStockAt: Math.max(0, Math.round(Number(form.lowStockAt) || 0)),
      editorsHandleOrders: form.editorsHandleOrders,
      noteLabel: form.noteLabel.trim() || 'Gift message or delivery note',
      receiptName: form.receiptName.trim(),
      receiptAddress: form.receiptAddress.trim(),
      vatNumber: form.vatNumber.trim(),
      companyNumber: form.companyNumber.trim(),
      returnsPage: form.returnsPage.trim(),
      downloadLimit: Number(form.downloadLimit),
      downloadDays: Number(form.downloadDays),
      downloadConsent: form.downloadConsent,
    }
    await $fetch<Record<string, unknown>, string>('/api/v1/shop', { method: 'POST', body: { action: 'settings', config } })
    await refresh()
  }, { key: 'save', successTitle: 'Shop settings saved', errorTitle: 'Couldn\'t save the shop settings' })
}
</script>

<template>
  <AdminPage
    title="Shop"
    description="Sell physical and digital products from your site. People pay on Stripe's checkout, into your own Stripe account."
    width="narrow"
  >

    <UAlert v-if="error" color="error" variant="soft" icon="i-lucide-circle-alert" :description="getErrorMessage(error, 'Could not load the shop')" />

    <template v-if="data">
      <UAlert v-if="!data.inPlan" color="warning" variant="soft" icon="i-lucide-lock" title="Your plan doesn't include a shop" description="Ask about a bigger plan to sell products." />

      <UCard>
        <div class="flex flex-wrap items-start justify-between gap-4">
          <div>
            <h2 class="font-semibold">{{ data.settings.enabled ? 'The shop is on' : 'The shop is off' }}</h2>
            <p class="text-sm text-gray-500 dark:text-gray-400 mt-1">
              <template v-if="data.settings.enabled">Products you publish are on sale. {{ data.productCount === 1 ? '1 product' : `${data.productCount} products` }} so far.</template>
              <template v-else>Turning it on adds Products to the admin menu and a Collections taxonomy for grouping them. Turning it off hides the shop and deletes nothing.</template>
            </p>
          </div>
          <div class="flex gap-2">
            <UButton v-if="data.settings.enabled" to="/admin/content/new?type=product" icon="i-lucide-plus" size="sm">New product</UButton>
            <UButton
              :color="data.settings.enabled ? 'neutral' : 'primary'"
              :variant="data.settings.enabled ? 'outline' : 'solid'"
              size="sm"
              :disabled="!data.inPlan && !data.settings.enabled"
              :loading="isRunning('switch')"
              @click="setEnabled(!data.settings.enabled)"
            >
              {{ data.settings.enabled ? 'Turn off' : 'Turn the shop on' }}
            </UButton>
          </div>
        </div>
        <UAlert
          v-if="data.settings.enabled && !data.paymentsReady"
          class="mt-4"
          color="warning"
          variant="soft"
          icon="i-lucide-credit-card"
          title="Payments aren't set up yet"
          description="Add your Stripe secret key and webhook secret in Settings → Payments before anyone can buy."
        />
        <p v-if="data.settings.enabled" class="mt-4 text-sm text-gray-500 dark:text-gray-400" data-testid="shop-feed-url">
          Google Shopping: add <code class="text-xs">{{ feedUrl }}</code> in Google Merchant Center as a scheduled fetch to list your products for free. Posted goods only; downloads aren't allowed there.
        </p>
      </UCard>

      <UCard>
        <form class="space-y-4" @submit.prevent="saveSettings">
          <h2 class="font-semibold">Prices and tax</h2>
          <UFormField label="Currency" hint="Every price in the shop is in this currency. Changing it doesn't convert prices you've already entered." required>
            <UInput v-model="form.currency" maxlength="3" required class="w-24 uppercase" />
          </UFormField>
          <UFormField label="Prices you enter">
            <URadioGroup v-model="taxMode" :items="taxItems" />
          </UFormField>
          <UFormField label="Collect tax with Stripe Tax">
            <USwitch v-model="form.stripeTax" label="Work out and collect VAT or sales tax at checkout" />
            <template #help>
              Stripe charges an extra fee per sale for this. It only collects tax where you've told Stripe you're registered, which is your job to arrange. Leave it off if you aren't registered for VAT or sales tax.
            </template>
          </UFormField>

          <h2 class="font-semibold pt-2">Delivery</h2>
          <UFormField label="Countries you post to" hint="Two-letter codes, separated by commas, such as GB, IE, FR, US. Leave empty to sell downloads only.">
            <UInput v-model="form.countries" class="w-full uppercase" />
          </UFormField>
          <p class="text-sm text-gray-500">
            Customers pick their country, then one of the options offered there, before paying. Give an option countries to charge differently abroad (such as Standard for GB, International for the rest), and a price per kg to charge by weight (set weights on product variants).
          </p>
          <div v-for="(option, i) in form.delivery" :key="option.id" class="space-y-3 rounded-lg border border-gray-200 dark:border-gray-800 p-3">
            <div class="grid gap-3 sm:grid-cols-2">
              <UFormField label="Delivery name" required><UInput v-model="option.label" maxlength="100" required class="w-full" /></UFormField>
              <UFormField label="Countries" hint="Blank: every country above"><UInput v-model="option.countries" placeholder="All" class="w-full uppercase" /></UFormField>
            </div>
            <div class="grid gap-3 sm:grid-cols-3">
              <UFormField :label="`Price per order (${form.currency})`"><UInput v-model.number="option.rate" type="number" min="0" :step="priceStep" class="w-full" /></UFormField>
              <UFormField :label="`Plus per kg (${form.currency})`" hint="Each started kg"><UInput v-model.number="option.perKg" type="number" min="0" :step="priceStep" class="w-full" /></UFormField>
              <UFormField :label="`Free from (${form.currency})`" hint="Blank: never free"><UInput v-model.number="option.freeOver" type="number" min="0" :step="priceStep" class="w-full" /></UFormField>
            </div>
            <UButton v-if="form.delivery.length > 1" size="xs" variant="ghost" color="error" icon="i-lucide-trash-2" @click="form.delivery.splice(i, 1)">Remove this option</UButton>
          </div>
          <UButton v-if="form.delivery.length < MAX_DELIVERY_OPTIONS" size="sm" variant="outline" color="neutral" icon="i-lucide-plus" @click="addDeliveryOption">Add a delivery option</UButton>

          <h2 class="font-semibold pt-2">Click and collect</h2>
          <USwitch v-model="form.collectionEnabled" label="Let customers collect their order instead of having it posted" />
          <template v-if="form.collectionEnabled">
            <div class="grid gap-3 sm:grid-cols-3">
              <UFormField label="Name at checkout"><UInput v-model="form.collectionLabel" maxlength="100" class="w-full" /></UFormField>
              <UFormField label="Notice needed (minutes)" hint="e.g. 60"><UInput v-model.number="form.collectionLeadMinutes" type="number" min="0" max="10080" class="w-full" /></UFormField>
              <UFormField label="Days ahead to offer" hint="0 = today only"><UInput v-model.number="form.collectionDays" type="number" min="0" max="14" class="w-full" /></UFormField>
            </div>
            <UFormField label="Where and how to collect" hint="Shown at checkout and in the receipt, e.g. the address and which door.">
              <UTextarea v-model="form.collectionInstructions" :rows="2" maxlength="500" class="w-full" />
            </UFormField>
            <p class="text-xs text-gray-500">
              Customers choose a time every 15 minutes within your opening hours in
              <NuxtLink to="/admin/settings?tab=Business" class="underline">Settings → Business</NuxtLink>
              (holiday hours included). Without opening hours, they choose a day. Collection is free.
            </p>
          </template>

          <h2 class="font-semibold pt-2">At checkout</h2>
          <UFormField hint="Make the codes in your Stripe dashboard (Product catalogue → Coupons): percentage or amount off, an end date, how many times each can be used, first orders only. Customers type them on Stripe's payment page.">
            <USwitch v-model="form.discountCodes" label="Accept discount codes" />
          </UFormField>
          <UFormField hint="Stripe's payment page asks for one and won't continue without it. You'll see it on the order, which helps couriers and collections.">
            <USwitch v-model="form.askPhone" label="Ask for a phone number (required at checkout)" />
          </UFormField>
          <UFormField hint="An optional box on Stripe's payment page, up to 255 characters. You'll see it on the order and the packing slip, and it's repeated in their receipt.">
            <USwitch v-model="form.askNote" label="Let customers add a note" />
          </UFormField>
          <UFormField v-if="form.askNote" label="Label for the note box" hint="Up to 50 characters"><UInput v-model="form.noteLabel" maxlength="50" class="w-full sm:w-80" /></UFormField>

          <h2 class="font-semibold pt-2">Stock</h2>
          <UFormField label="Tell me when stock falls to" hint="Admins get a notification (and an email, unless they've turned it off in their account) when an order takes a product to this many or fewer, and when it sells out. 0 turns it off.">
            <UInput v-model.number="form.lowStockAt" type="number" min="0" max="100000" class="w-32" />
          </UFormField>

          <h2 class="font-semibold pt-2">Orders</h2>
          <UFormField hint="For whoever packs and posts. Editors can then open Orders, see customers' names and addresses, mark orders sent, print packing slips, resend receipts and download the CSV. Refunds and the sales summary stay with admins.">
            <USwitch v-model="form.editorsHandleOrders" label="Editors can handle orders" />
          </UFormField>

          <h2 class="font-semibold pt-2">On receipts</h2>
          <p class="text-xs text-gray-500">In the UK and EU, an order confirmation should say who the seller is and give a postal address. Blank name and address are taken from <NuxtLink to="/admin/settings?tab=Business" class="underline">Settings → Business</NuxtLink>, whose email and phone are shown too. These details appear only on receipts and order pages, not on your site.</p>
          <div class="grid gap-3 sm:grid-cols-2">
            <UFormField label="Seller name" hint="Your business or legal name"><UInput v-model="form.receiptName" maxlength="200" class="w-full" /></UFormField>
            <UFormField label="VAT number" hint="Only if you're VAT registered"><UInput v-model="form.vatNumber" maxlength="30" placeholder="GB 123 4567 89" class="w-full" /></UFormField>
            <UFormField label="Address" class="sm:row-span-2"><UTextarea v-model="form.receiptAddress" :rows="3" maxlength="500" class="w-full" /></UFormField>
            <UFormField label="Company number" hint="For a limited company"><UInput v-model="form.companyNumber" maxlength="30" class="w-full" /></UFormField>
          </div>

          <h2 class="font-semibold pt-2">Returns</h2>
          <UFormField label="Returns policy page" hint="The slug of a page you've written, such as returns. Buyers tick a box to say they've read it. In the UK and EU people buying online can usually cancel within 14 days; this isn't legal advice, so check what applies to you.">
            <UInput v-model="form.returnsPage" placeholder="returns" class="w-64" />
          </UFormField>

          <h2 class="font-semibold pt-2">Downloads</h2>
          <div class="grid gap-3 sm:grid-cols-2">
            <UFormField label="Downloads per purchase" required><UInput v-model.number="form.downloadLimit" type="number" min="1" max="100" required class="w-32" /></UFormField>
            <UFormField label="Link works for (days)" required><UInput v-model.number="form.downloadDays" type="number" min="1" max="3650" required class="w-32" /></UFormField>
          </div>
          <UFormField hint="In the UK and EU, someone who buys a download can usually cancel within 14 days, even after downloading, unless they agreed to get it straight away and to lose that right. With this on, they tick a box saying so at checkout, and their receipt confirms it. Turn it off only if you don't sell to the UK or EU. This isn't legal advice.">
            <USwitch v-model="form.downloadConsent" label="Ask download buyers to give up their 14-day right to cancel" />
          </UFormField>

          <div class="flex justify-end">
            <UButton type="submit" :loading="isRunning('save')">Save</UButton>
          </div>
        </form>
      </UCard>
    </template>
  </AdminPage>
</template>

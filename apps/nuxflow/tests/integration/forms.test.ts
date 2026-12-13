import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import type { H3Event } from 'h3'
import { initTestDb, teardownTestDb, getCurrentTestDb } from '../helpers/db'
import { createMockEvent } from '../helpers/event'
import { seedSite, seedUser, seedRole } from '../helpers/seed'
import { forms, formSubmissions, auditLogs } from '@nuxflow/db/schema'
import type { FormField } from '@nuxflow/db/schema'
import { and, eq } from 'drizzle-orm'
import { ulid } from 'ulid'

vi.mock('../../server/utils/db', () => ({
  useDb: () => getCurrentTestDb(),
  getD1: () => null,
}))

// rate-limit.ts relies on Nitro's auto-imported `useDb` global (not an explicit import),
// which isn't available in the Vitest environment — every other integration test whose
// route calls rateLimit() mocks it out the same way (see users-pending-resend.test.ts).
// The rate limiter's own atomic-increment logic is covered separately in
// tests/unit/rate-limit-memory.test.ts.
vi.mock('../../server/utils/rate-limit', () => ({
  rateLimit: vi.fn().mockResolvedValue(undefined),
}))

// moderateText() itself is tested directly in moderation.test.ts — mocked here so the
// dedicated AI-moderation describe block below can control its verdict.
const mockModerateText = vi.fn().mockResolvedValue(null)
vi.mock('../../server/utils/moderation', () => ({
  moderateText: (...args: unknown[]) => mockModerateText(...args),
}))

const mockSendTemplatedEmail = vi.fn().mockResolvedValue({ ok: true })
vi.mock('../../server/utils/email-template', () => ({
  sendTemplatedEmail: (...args: unknown[]) => mockSendTemplatedEmail(...args),
}))

const { default: listHandler } = await import('../../server/api/v1/forms/index.get')
const { default: createHandler } = await import('../../server/api/v1/forms/index.post')
const { default: getHandler } = await import('../../server/api/v1/forms/[formIdentifier]/index.get')
const { default: patchHandler } = await import('../../server/api/v1/forms/[formIdentifier]/index.patch')
const { default: submissionsHandler } = await import('../../server/api/v1/forms/[formIdentifier]/submissions.get')
const { default: submitHandler } = await import('../../server/api/v1/forms/[formIdentifier]/submit.post')
const { default: submissionPatchHandler } = await import('../../server/api/v1/forms/[formIdentifier]/submissions/[id].patch')
const { default: submissionDeleteHandler } = await import('../../server/api/v1/forms/[formIdentifier]/submissions/[id].delete')
const { default: formDeleteHandler } = await import('../../server/api/v1/forms/[formIdentifier]/index.delete')

const SITE = 'site-forms-01'
const OTHER_SITE = 'site-forms-02'

let editorId: string
let authorId: string
let adminId: string

const SAMPLE_FIELDS: FormField[] = [
  { id: 'f1', type: 'text', label: 'Full name', name: 'fullName', required: true },
  { id: 'f2', type: 'email', label: 'Email', name: 'email', required: true },
]

beforeAll(async () => {
  await initTestDb()
  const db = getCurrentTestDb()

  await seedSite(db, { id: SITE, domain: 'forms.localhost' })
  await seedSite(db, { id: OTHER_SITE, domain: 'forms2.localhost' })

  editorId = await seedUser(db, { email: 'editor@forms.test', name: 'Editor' })
  authorId = await seedUser(db, { email: 'author@forms.test', name: 'Author' })

  await seedRole(db, editorId, SITE, 'editor')
  await seedRole(db, authorId, SITE, 'author')
  adminId = await seedUser(db, { email: 'admin@forms.test', name: 'Admin' })
  await seedRole(db, adminId, SITE, 'admin')
})

function adminEvent(opts: { body?: unknown; params?: Record<string, string> } = {}) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: adminId, name: 'Admin', email: 'admin@forms.test' } },
    body: opts.body,
    params: opts.params,
  }) as unknown as H3Event
}

afterAll(teardownTestDb)

type Handler = (e: H3Event) => Promise<unknown>

function editorEvent(opts: { body?: unknown; params?: Record<string, string>; query?: Record<string, string> } = {}) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: editorId, name: 'Editor', email: 'editor@forms.test' } },
    body: opts.body,
    params: opts.params,
    query: opts.query,
  }) as unknown as H3Event
}

function authorEvent(opts: { body?: unknown; params?: Record<string, string> } = {}) {
  return createMockEvent({
    siteId: SITE,
    session: { user: { id: authorId, name: 'Author', email: 'author@forms.test' } },
    body: opts.body,
    params: opts.params,
  }) as unknown as H3Event
}

function publicEvent(opts: { body?: unknown; params?: Record<string, string>; ip?: string } = {}) {
  return createMockEvent({
    siteId: SITE,
    session: null,
    body: opts.body,
    params: opts.params,
    headers: { 'cf-connecting-ip': opts.ip ?? '198.51.100.20' },
  }) as unknown as H3Event
}

async function seedForm(overrides: Partial<typeof forms.$inferInsert> = {}) {
  const db = getCurrentTestDb()
  const id = overrides.id ?? ulid()
  const slug = overrides.slug ?? `survey-${id.toLowerCase()}`
  await db.insert(forms).values({
    id, siteId: SITE, name: 'Survey', slug,
    fields: SAMPLE_FIELDS, status: 'active',
    ...overrides,
  })
  return { id, slug }
}

describe('GET /api/v1/forms', () => {
  it('throws 403 for author (below editor)', async () => {
    await expect((listHandler as Handler)(authorEvent())).rejects.toMatchObject({ statusCode: 403 })
  })

  it('lists forms scoped to the current site', async () => {
    const { id } = await seedForm({ name: 'Visible Form' })
    await seedForm({ id: ulid(), siteId: OTHER_SITE, name: 'Other Site Form', slug: 'other-form' })

    const result = await (listHandler as Handler)(editorEvent()) as { forms: { id: string; name: string }[] }
    expect(result.forms.some(f => f.id === id)).toBe(true)
    expect(result.forms.some(f => f.name === 'Other Site Form')).toBe(false)
  })
})

describe('POST /api/v1/forms', () => {
  it('creates a form with fields and writes an audit log', async () => {
    const slug = `new-form-${ulid().toLowerCase()}`
    const event = editorEvent({ body: { name: 'New Form', slug, fields: SAMPLE_FIELDS, status: 'draft' } })
    const result = await (createHandler as Handler)(event) as { id: string }

    const db = getCurrentTestDb()
    const row = await db.query.forms.findFirst({ where: eq(forms.id, result.id) })
    expect(row?.name).toBe('New Form')
    expect(row?.status).toBe('draft')
    expect((row?.fields as FormField[]).length).toBe(2)

    const log = await db.query.auditLogs.findFirst({
      where: and(eq(auditLogs.resource, 'form'), eq(auditLogs.resourceId, result.id)),
    })
    expect(log?.action).toBe('create')
  })

  it('throws 403 for author (below editor)', async () => {
    await expect(
      (createHandler as Handler)(authorEvent({ body: { name: 'X', slug: `x-${ulid()}` } })),
    ).rejects.toMatchObject({ statusCode: 403 })
  })
})

describe('GET /api/v1/forms/:formIdentifier', () => {
  it('returns a single form by id', async () => {
    const { id } = await seedForm({ name: 'Fetchable' })
    const result = await (getHandler as Handler)(editorEvent({ params: { formIdentifier: id } })) as { id: string; name: string }
    expect(result.name).toBe('Fetchable')
  })

  it('throws 404 for a form on another site', async () => {
    const { id } = await seedForm({ id: ulid(), siteId: OTHER_SITE, name: 'Foreign', slug: 'foreign-form' })
    await expect(
      (getHandler as Handler)(editorEvent({ params: { formIdentifier: id } })),
    ).rejects.toMatchObject({ statusCode: 404 })
  })
})

describe('PATCH /api/v1/forms/:formIdentifier', () => {
  it('updates form status', async () => {
    const { id } = await seedForm({ status: 'draft' })
    await (patchHandler as Handler)(editorEvent({ params: { formIdentifier: id }, body: { status: 'active' } }))

    const db = getCurrentTestDb()
    const row = await db.query.forms.findFirst({ where: eq(forms.id, id) })
    expect(row?.status).toBe('active')
  })
})

describe('POST /api/v1/forms/:formIdentifier/submit (public)', () => {
  it('accepts a valid submission matching the declared fields', async () => {
    const { id, slug } = await seedForm({ status: 'active' })
    const event = publicEvent({ params: { formIdentifier: slug }, body: { data: { fullName: 'Jane Doe', email: 'jane@example.com' } } })
    const result = await (submitHandler as Handler)(event) as { success: boolean }
    expect(result.success).toBe(true)

    const db = getCurrentTestDb()
    const submission = await db.query.formSubmissions.findFirst({ where: eq(formSubmissions.formId, id) })
    expect(submission).toBeDefined()
    expect((submission!.data as Record<string, unknown>).fullName).toBe('Jane Doe')
  })

  describe('checkbox values', () => {
    const fields: FormField[] = [{ id: 'c1', type: 'checkbox', label: 'Pick', name: 'pick', required: false }]
    const submit = (slug: string, pick: unknown) => (submitHandler as Handler)(publicEvent({
      params: { formIdentifier: slug },
      body: { data: { pick } },
    }))

    it('accepts an ordinary selection', async () => {
      const { slug } = await seedForm({ fields })
      await expect(submit(slug, ['a', 'b'])).resolves.toMatchObject({ success: true })
    })

    it('rejects too many values', async () => {
      const { slug } = await seedForm({ fields })
      await expect(submit(slug, Array.from({ length: 101 }, (_, i) => String(i)))).rejects.toMatchObject({ statusCode: 422 })
    })

    it('rejects an oversized value, as it would in any other field', async () => {
      const { slug } = await seedForm({ fields })
      await expect(submit(slug, ['x'.repeat(10_001)])).rejects.toMatchObject({ statusCode: 422 })
    })
  })

  it('rejects a submission with an unknown field', async () => {
    const { slug } = await seedForm({ status: 'active' })
    const event = publicEvent({
      params: { formIdentifier: slug },
      body: { data: { fullName: 'X', email: 'x@example.com', notAField: 'hack' } },
      ip: '198.51.100.30',
    })
    await expect((submitHandler as Handler)(event)).rejects.toMatchObject({ statusCode: 422 })
  })

  it('rejects a submission missing a required field', async () => {
    const { slug } = await seedForm({ status: 'active' })
    const event = publicEvent({ params: { formIdentifier: slug }, body: { data: { fullName: 'Only Name' } }, ip: '198.51.100.31' })
    await expect((submitHandler as Handler)(event)).rejects.toMatchObject({ statusCode: 422 })
  })

  it('rejects a submission to a non-active (draft) form', async () => {
    const { slug } = await seedForm({ status: 'draft' })
    const event = publicEvent({ params: { formIdentifier: slug }, body: { data: { fullName: 'X', email: 'x@example.com' } }, ip: '198.51.100.32' })
    await expect((submitHandler as Handler)(event)).rejects.toMatchObject({ statusCode: 403 })
  })

  it('throws 404 for a nonexistent form', async () => {
    const event = publicEvent({ params: { formIdentifier: 'does-not-exist' }, body: { data: {} }, ip: '198.51.100.33' })
    await expect((submitHandler as Handler)(event)).rejects.toMatchObject({ statusCode: 404 })
  })
})

// AI moderation runs in the background (waitUntil — fire-and-forget in this test
// environment), so these poll for the eventual DB update rather than the handler's own
// (synchronous, pre-moderation) return value. Same pattern as comments.test.ts.
async function waitFor(predicate: () => Promise<boolean> | boolean, timeoutMs = 2000, intervalMs = 10): Promise<void> {
  const startedAt = Date.now()
  while (Date.now() - startedAt < timeoutMs) {
    if (await predicate()) return
    await new Promise(resolve => setTimeout(resolve, intervalMs))
  }
  throw new Error(`waitFor: condition not met within ${timeoutMs}ms`)
}

describe('POST /api/v1/forms/:formIdentifier/submit — AI moderation', () => {
  it('auto-flags a submission as spam when the AI model flags it', async () => {
    mockModerateText.mockResolvedValueOnce({ flagged: true, reason: 'Promotional link spam' })
    const { id, slug } = await seedForm({ status: 'active' })
    const db = getCurrentTestDb()

    const event = publicEvent({
      params: { formIdentifier: slug },
      body: { data: { fullName: 'Spammer', email: 'spam@example.com' } },
      ip: '198.51.100.50',
    })
    await (submitHandler as Handler)(event)

    await waitFor(async () => {
      const submission = await db.query.formSubmissions.findFirst({ where: eq(formSubmissions.formId, id) })
      return submission?.status === 'spam'
    })
  })

  it('leaves a submission status "new" when the AI model does not flag it', async () => {
    mockModerateText.mockResolvedValueOnce({ flagged: false, reason: '' })
    const { id, slug } = await seedForm({ status: 'active' })
    const db = getCurrentTestDb()

    const event = publicEvent({
      params: { formIdentifier: slug },
      body: { data: { fullName: 'Genuine Person', email: 'genuine@example.com' } },
      ip: '198.51.100.51',
    })
    await (submitHandler as Handler)(event)

    await waitFor(() => mockModerateText.mock.calls.length > 0)

    const submission = await db.query.formSubmissions.findFirst({
      where: (t, { eq: eqOp, and: andOp }) => andOp(eqOp(t.formId, id), eqOp(t.status, 'new')),
    })
    expect(submission).toBeDefined()
  })
})

describe('GET /api/v1/forms/:formIdentifier/submissions', () => {
  it('lists submissions for a form', async () => {
    const { id, slug } = await seedForm({ status: 'active' })
    await (submitHandler as Handler)(publicEvent({
      params: { formIdentifier: slug }, body: { data: { fullName: 'Listed', email: 'listed@example.com' } }, ip: '198.51.100.40',
    }))

    const result = await (submissionsHandler as Handler)(
      editorEvent({ params: { formIdentifier: id } }),
    ) as { submissions: unknown[]; total: number }
    expect(result.total).toBe(1)
  })

  it('throws 403 for author (below editor)', async () => {
    const { id } = await seedForm()
    await expect(
      (submissionsHandler as Handler)(authorEvent({ params: { formIdentifier: id } })),
    ).rejects.toMatchObject({ statusCode: 403 })
  })
})

async function seedSubmissions(formId: string, statuses: Array<'new' | 'read' | 'spam' | 'archived'>, siteId = SITE) {
  const db = getCurrentTestDb()
  const ids: string[] = []
  for (const status of statuses) {
    const id = ulid()
    ids.push(id)
    await db.insert(formSubmissions).values({ id, formId, siteId, data: { fullName: `Person ${id}`, email: 'p@example.com' }, status })
  }
  return ids
}

describe('submissions inbox', () => {
  it('finds submissions by any answer, ignoring case', async () => {
    const { id } = await seedForm()
    const [first] = await seedSubmissions(id, ['new', 'read'])
    await getCurrentTestDb().update(formSubmissions).set({ data: { fullName: 'Sam Boiler', email: 'sam@example.com' } }).where(eq(formSubmissions.id, first!))
    type Res = { submissions: Array<{ id: string }>; total: number }
    const res = await (submissionsHandler as Handler)(editorEvent({ params: { formIdentifier: id }, query: { q: 'boiler' } })) as Res
    expect(res.submissions.map(s => s.id)).toEqual([first])
    expect(res.total).toBe(1)
  })

  it('filters by status and returns per-status counts', async () => {
    const { id } = await seedForm()
    await seedSubmissions(id, ['new', 'new', 'read', 'spam', 'archived'])

    type Res = { submissions: Array<{ status: string }>; total: number; counts: Record<string, number> }
    const all = await (submissionsHandler as Handler)(editorEvent({ params: { formIdentifier: id } })) as Res
    expect(all.total).toBe(5)
    expect(all.counts).toEqual({ new: 2, read: 1, archived: 1, spam: 1 })

    const inbox = await (submissionsHandler as Handler)(editorEvent({ params: { formIdentifier: id }, query: { status: 'inbox' } })) as Res
    expect(inbox.total).toBe(3)
    expect(inbox.submissions.every(s => s.status === 'new' || s.status === 'read')).toBe(true)

    const spam = await (submissionsHandler as Handler)(editorEvent({ params: { formIdentifier: id }, query: { status: 'spam' } })) as Res
    expect(spam.submissions.map(s => s.status)).toEqual(['spam'])
  })

  it('rejects an unknown status filter', async () => {
    const { id } = await seedForm()
    await expect((submissionsHandler as Handler)(editorEvent({ params: { formIdentifier: id }, query: { status: 'deleted' } })))
      .rejects.toMatchObject({ statusCode: 422 })
  })

  it('lists submission and unread counts per form, leaving spam out', async () => {
    const { id } = await seedForm({ name: 'Counted' })
    await seedSubmissions(id, ['new', 'read', 'spam'])
    const result = await (listHandler as Handler)(editorEvent()) as { forms: Array<{ id: string; submissionCount: number; newCount: number }> }
    expect(result.forms.find(f => f.id === id)).toMatchObject({ submissionCount: 2, newCount: 1 })
  })

  it('updates the status of a submission and audits it', async () => {
    const db = getCurrentTestDb()
    const { id } = await seedForm()
    const [subId] = await seedSubmissions(id, ['new'])

    await (submissionPatchHandler as Handler)(editorEvent({ params: { formIdentifier: id, id: subId! }, body: { status: 'archived' } }))

    const row = await db.query.formSubmissions.findFirst({ where: eq(formSubmissions.id, subId!) })
    expect(row?.status).toBe('archived')
    const audit = await db.query.auditLogs.findFirst({ where: and(eq(auditLogs.resource, 'form_submission'), eq(auditLogs.resourceId, subId!)) })
    expect(audit?.action).toBe('update')
  })

  it('refuses a submission that belongs to a different form or site', async () => {
    const { id: formA } = await seedForm()
    const { id: formB } = await seedForm()
    const [subOfB] = await seedSubmissions(formB, ['new'])
    await expect((submissionPatchHandler as Handler)(editorEvent({ params: { formIdentifier: formA, id: subOfB! }, body: { status: 'spam' } })))
      .rejects.toMatchObject({ statusCode: 404 })

    const otherForm = ulid()
    await getCurrentTestDb().insert(forms).values({ id: otherForm, siteId: OTHER_SITE, name: 'Other', slug: `other-${otherForm.toLowerCase()}`, fields: SAMPLE_FIELDS, status: 'active' })
    const [foreign] = await seedSubmissions(otherForm, ['new'], OTHER_SITE)
    await expect((submissionPatchHandler as Handler)(editorEvent({ params: { formIdentifier: otherForm, id: foreign! }, body: { status: 'spam' } })))
      .rejects.toMatchObject({ statusCode: 404 })
  })

  it('requires editor and a valid status', async () => {
    const { id } = await seedForm()
    const [subId] = await seedSubmissions(id, ['new'])
    await expect((submissionPatchHandler as Handler)(authorEvent({ params: { formIdentifier: id, id: subId! }, body: { status: 'read' } })))
      .rejects.toMatchObject({ statusCode: 403 })
    await expect((submissionPatchHandler as Handler)(editorEvent({ params: { formIdentifier: id, id: subId! }, body: { status: 'deleted' } })))
      .rejects.toMatchObject({ statusCode: 422 })
  })
})

describe('POST /api/v1/forms/:formIdentifier/submit — steps and conditional questions', () => {
  const LOGIC_FIELDS = [
    { id: 'l1', type: 'select', label: 'Service', name: 'service', required: true, options: [{ label: 'Boiler repair', value: 'boiler' }, { label: 'Plumbing', value: 'plumbing' }] },
    { id: 'l2', type: 'step', label: 'About your boiler', name: 'step_1' },
    { id: 'l3', type: 'text', label: 'Boiler make', name: 'boilerMake', required: true, showIf: { field: 'service', op: 'equals', value: 'boiler' } },
    { id: 'l4', type: 'text', label: 'Postcode', name: 'postcode', required: true },
  ] as unknown as FormField[]

  async function latest(formId: string) {
    const db = getCurrentTestDb()
    const rows = await db.select().from(formSubmissions).where(eq(formSubmissions.formId, formId))
    return rows.at(-1)!
  }

  it('requires a shown question', async () => {
    const { slug } = await seedForm({ fields: LOGIC_FIELDS })
    await expect((submitHandler as Handler)(publicEvent({ params: { formIdentifier: slug }, body: { data: { service: 'boiler', postcode: 'YO1' } } })))
      .rejects.toMatchObject({ statusCode: 422 })
  })

  it('doesn\'t require a hidden question, and drops its stale answer', async () => {
    const { id, slug } = await seedForm({ fields: LOGIC_FIELDS })
    await (submitHandler as Handler)(publicEvent({ params: { formIdentifier: slug }, body: { data: { service: 'plumbing', boilerMake: 'left over', postcode: 'YO1' } } }))
    expect((await latest(id)).data).toEqual({ service: 'plumbing', postcode: 'YO1' })
  })

  it('keeps a shown answer, and never stores the step heading', async () => {
    const { id, slug } = await seedForm({ fields: LOGIC_FIELDS })
    await (submitHandler as Handler)(publicEvent({ params: { formIdentifier: slug }, body: { data: { service: 'boiler', boilerMake: 'Worcester', postcode: 'YO1', step_1: 'x' } } }))
    expect((await latest(id)).data).toEqual({ service: 'boiler', boilerMake: 'Worcester', postcode: 'YO1' })
  })
})

describe('form definitions (builder rules)', () => {
  it('makes a new form live by default', async () => {
    const { id } = await (createHandler as Handler)(editorEvent({ body: { name: 'Live', slug: 'live-by-default', fields: SAMPLE_FIELDS } })) as { id: string }
    const row = await getCurrentTestDb().query.forms.findFirst({ where: eq(forms.id, id) })
    expect(row?.status).toBe('active')
  })

  it("refuses an address another form uses, or the contact form's", async () => {
    await seedForm({ slug: 'taken-slug' })
    await expect((createHandler as Handler)(editorEvent({ body: { name: 'Dup', slug: 'taken-slug' } }))).rejects.toMatchObject({ statusCode: 409 })
    await expect((createHandler as Handler)(editorEvent({ body: { name: 'Contact', slug: 'contact' } }))).rejects.toMatchObject({ statusCode: 409 })
    await expect((createHandler as Handler)(editorEvent({ body: { name: 'Bad', slug: 'Has Spaces' } }))).rejects.toMatchObject({ statusCode: 422 })
  })

  it('refuses malformed field definitions and duplicate field names', async () => {
    await expect((createHandler as Handler)(editorEvent({ body: { name: 'X', slug: 'bad-fields', fields: [{ id: 'a', type: 'nonsense', label: 'A', name: 'a' }] } }))).rejects.toMatchObject({ statusCode: 422 })
    await expect((createHandler as Handler)(editorEvent({ body: { name: 'X', slug: 'dup-fields', fields: [{ id: 'a', type: 'text', label: 'A', name: 'same' }, { id: 'b', type: 'text', label: 'B', name: 'same' }] } }))).rejects.toMatchObject({ statusCode: 422 })
  })

  it('returns the confirmation message after submitting', async () => {
    const { slug } = await seedForm({ successMessage: 'Thanks, we will call you.', redirectUrl: null })
    const result = await (submitHandler as Handler)(publicEvent({ params: { formIdentifier: slug }, body: { data: { fullName: 'A', email: 'a@example.com' } } })) as { successMessage: string }
    expect(result.successMessage).toBe('Thanks, we will call you.')
  })

  it('keeps the saved redirect when an update leaves it out', async () => {
    const { id } = await seedForm({ redirectUrl: '/thanks' })
    await (patchHandler as Handler)(editorEvent({ params: { formIdentifier: id }, body: { name: 'Renamed' } }))
    expect((await getCurrentTestDb().query.forms.findFirst({ where: eq(forms.id, id) }))?.redirectUrl).toBe('/thanks')
  })
})

describe('submitted answers are checked against their field types', () => {
  const TYPED: FormField[] = [
    { id: 't1', type: 'email', label: 'Email', name: 'email', required: true },
    { id: 't2', type: 'number', label: 'Guests', name: 'guests' },
    { id: 't3', type: 'select', label: 'Room', name: 'room', options: [{ label: 'Big', value: 'big' }] },
    { id: 't4', type: 'checkbox', label: 'Extras', name: 'extras', required: true, options: [{ label: 'Tea', value: 'tea' }] },
  ]
  const submit = async (slug: string, data: Record<string, unknown>) =>
    (submitHandler as Handler)(publicEvent({ params: { formIdentifier: slug }, body: { data } }))

  it('accepts well-formed answers', async () => {
    const { slug } = await seedForm({ fields: TYPED })
    await expect(submit(slug, { email: 'a@example.com', guests: '3', room: 'big', extras: ['tea'] })).resolves.toBeDefined()
  })

  it('refuses a bad email, a non-number, an unlisted choice and no ticked required box', async () => {
    const { slug } = await seedForm({ fields: TYPED })
    for (const bad of [
      { email: 'nope', extras: ['tea'] },
      { email: 'a@example.com', guests: 'lots', extras: ['tea'] },
      { email: 'a@example.com', room: 'shed', extras: ['tea'] },
      { email: 'a@example.com', extras: [] },
    ]) {
      await expect(submit(slug, bad)).rejects.toMatchObject({ statusCode: 422 })
    }
  })

  it('pretends to accept a submission that fills the honeypot, and keeps nothing', async () => {
    const { id, slug } = await seedForm()
    await (submitHandler as Handler)(publicEvent({ params: { formIdentifier: slug }, body: { data: { fullName: 'Bot', email: 'b@example.com' }, website: 'http://spam' } }))
    const rows = await getCurrentTestDb().select().from(formSubmissions).where(eq(formSubmissions.formId, id))
    expect(rows).toHaveLength(0)
  })
})

describe('deleting forms and submissions', () => {
  it('deletes one submission (admin only)', async () => {
    const { id, slug } = await seedForm()
    await (submitHandler as Handler)(publicEvent({ params: { formIdentifier: slug }, body: { data: { fullName: 'A', email: 'a@example.com' } } }))
    const [row] = await getCurrentTestDb().select().from(formSubmissions).where(eq(formSubmissions.formId, id))
    await expect((submissionDeleteHandler as Handler)(editorEvent({ params: { formIdentifier: id, id: row!.id } }))).rejects.toMatchObject({ statusCode: 403 })
    await (submissionDeleteHandler as Handler)(adminEvent({ params: { formIdentifier: id, id: row!.id } }))
    expect(await getCurrentTestDb().select().from(formSubmissions).where(eq(formSubmissions.id, row!.id))).toHaveLength(0)
  })

  it('deletes a form with its submissions', async () => {
    const { id, slug } = await seedForm()
    await (submitHandler as Handler)(publicEvent({ params: { formIdentifier: slug }, body: { data: { fullName: 'A', email: 'a@example.com' } } }))
    await (formDeleteHandler as Handler)(adminEvent({ params: { formIdentifier: id } }))
    const db = getCurrentTestDb()
    expect(await db.query.forms.findFirst({ where: eq(forms.id, id) })).toBeUndefined()
    expect(await db.select().from(formSubmissions).where(eq(formSubmissions.formId, id))).toHaveLength(0)
  })
})

describe('form autoresponder', () => {
  it('saves autoresponder settings and sends a plain-text confirmation to the submitter', async () => {
    mockSendTemplatedEmail.mockClear()
    const created = await (createHandler as Handler)(editorEvent({
      body: {
        name: 'Contact Us',
        slug: 'contact-autoresponder',
        fields: SAMPLE_FIELDS,
        notifications: {
          enabled: false,
          autoresponderEnabled: true,
          autoresponderSubject: 'We got your note',
          autoresponderBody: 'Thanks for writing.\n\nWe reply within one business day.',
        },
      },
    })) as { id: string }

    expect(created.id).toBeTruthy()

    await (submitHandler as Handler)(publicEvent({
      params: { formIdentifier: 'contact-autoresponder' },
      body: { data: { fullName: '<script>evil()</script>', email: 'visitor@example.com' } },
      ip: '198.51.100.61',
    }))

    await waitFor(() => mockSendTemplatedEmail.mock.calls.length > 0)
    const call = mockSendTemplatedEmail.mock.calls.find(([, opts]) => (opts as { category?: string }).category === 'form_autoresponder')
    expect(call).toBeDefined()
    const emailOpts = call![1] as {
      to: string
      subject: string
      headers?: Record<string, string>
      template: { paragraphs: string[] }
    }
    expect(emailOpts.to).toBe('visitor@example.com')
    expect(emailOpts.subject).toBe('We got your note')
    expect(emailOpts.headers?.['Auto-Submitted']).toBe('auto-replied')
    expect(emailOpts.template.paragraphs).toEqual([
      'Thanks for writing.',
      'We reply within one business day.',
    ])
    // Never reflects visitor-supplied answers in the autoresponder.
    expect(emailOpts.template.paragraphs.join(' ')).not.toContain('evil()')
  })

  it('does not send an autoresponder when AI moderation flags the submission as spam', async () => {
    mockSendTemplatedEmail.mockClear()
    mockModerateText.mockResolvedValueOnce({ flagged: true, reason: 'spam' })
    const { id, slug } = await seedForm({
      notifications: {
        enabled: false,
        autoresponderEnabled: true,
        autoresponderSubject: 'Should not send',
      },
    })

    await (submitHandler as Handler)(publicEvent({
      params: { formIdentifier: slug },
      body: { data: { fullName: 'Spammer', email: 'victim@example.com' } },
      ip: '198.51.100.62',
    }))

    const db = getCurrentTestDb()
    await waitFor(async () => {
      const sub = await db.query.formSubmissions.findFirst({ where: eq(formSubmissions.formId, id) })
      return sub?.status === 'spam'
    })
    expect(mockSendTemplatedEmail).not.toHaveBeenCalled()
  })
})
